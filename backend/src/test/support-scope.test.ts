import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import mongoose from 'mongoose'
import { createApp } from '../app.js'
import { connectDatabase, disconnectDatabase } from '../config/db.js'
import { hashPassword } from '../services/auth.service.js'
import { seedRbac } from '../services/seed.service.js'
import { Role, RolePermission, User, UserRole } from '../models/core.js'
import { ClassModel, Student } from '../models/school.js'
import { FollowUp, Intervention, RecognitionPlan, WatchlistEntry } from '../models/support.js'

const PASSWORD = 'ScopedSupport2026'
let app: Express
let token = ''
let hiddenWatchlistId = ''
let hiddenStudentId = ''

async function login(email: string) {
  let res = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD })
  if (res.body.data.twoFactorRequired) {
    res = await request(app)
      .post('/api/v1/auth/2fa/verify')
      .send({ challenge: res.body.data.challenge, code: res.body.data.devCode })
    expect(res.status).toBe(200)
  }
  return res.body.data.accessToken as string
}

beforeAll(async () => {
  app = createApp()
  await connectDatabase()
  await mongoose.connection.dropDatabase()
  await seedRbac()

  const assignedClass = await ClassModel.create({ name: 'Assigned Support Class', level: 'O' })
  const hiddenClass = await ClassModel.create({ name: 'Hidden Support Class', level: 'O' })
  const ownStudent = await Student.create({
    studentId: 'SUP-001', admissionNumber: 'ADM-SUP-001', firstName: 'Visible',
    lastName: 'Student', fullName: 'Visible Student', gender: 'female', classId: assignedClass._id,
    currentBalance: 32, riskLevel: 'red',
  })
  const hiddenStudent = await Student.create({
    studentId: 'SUP-002', admissionNumber: 'ADM-SUP-002', firstName: 'Hidden',
    lastName: 'Student', fullName: 'Hidden Student', gender: 'male', classId: hiddenClass._id,
    currentBalance: 20, riskLevel: 'red',
  })

  hiddenStudentId = String(hiddenStudent._id)

  const user = await User.create({
    name: 'Scoped Support Staff', email: 'scoped-support@test.rw',
    passwordHash: await hashPassword(PASSWORD), emailVerified: true, status: 'active',
    assignedClassIds: [assignedClass._id],
  })
  const role = await Role.create({ key: 'SCOPED_SUPPORT_TEST', name: 'Scoped support test', description: 'Test-only scope', isSystem: false })
  await UserRole.create({ userId: user._id, roleId: role._id, assignedAt: new Date() })
  await RolePermission.insertMany([
    'students.view_assigned',
    'risk.escalate',
    'interventions.view',
    'followups.view',
    'recognition.view',
    'blacklist.view',
    'blacklist.manage',
  ].map((permission) => ({ roleId: role._id, permission })))

  await Intervention.create([
    { studentId: ownStudent._id, title: 'Visible intervention', plan: 'Support plan for visible student', assignedTo: user._id, createdBy: user._id },
    { studentId: hiddenStudent._id, title: 'Hidden intervention', plan: 'Confidential plan for hidden student', assignedTo: user._id, createdBy: user._id },
  ])
  await FollowUp.create([
    { studentId: ownStudent._id, dueDate: new Date(), assignedTo: user._id, createdBy: user._id },
    { studentId: hiddenStudent._id, dueDate: new Date(), assignedTo: user._id, createdBy: user._id },
  ])
  await RecognitionPlan.create([
    { studentId: ownStudent._id, title: 'Visible plan', reason: 'Support positive progress', supportStaffId: user._id, createdBy: user._id },
    { studentId: hiddenStudent._id, title: 'Hidden plan', reason: 'Private support plan', supportStaffId: user._id, createdBy: user._id },
  ])
  await WatchlistEntry.create({
    studentId: ownStudent._id, level: 'watch', reason: 'Visible support monitoring', addedBy: user._id,
  })
  const hiddenWatchlist = await WatchlistEntry.create({
    studentId: hiddenStudent._id, level: 'watch', reason: 'Private support monitoring', addedBy: user._id,
  })
  hiddenWatchlistId = String(hiddenWatchlist._id)
  token = await login(user.email)
})

afterAll(async () => {
  await mongoose.connection.dropDatabase().catch(() => undefined)
  await disconnectDatabase()
})

describe('student-scoped support lists', () => {
  it('limits interventions to students in the staff member visibility scope', async () => {
    const res = await request(app).get('/api/v1/interventions').set({ Authorization: `Bearer ${token}` })
    expect(res.status).toBe(200)
    expect(res.body.data.map((item: { title: string }) => item.title)).toEqual(['Visible intervention'])
  })

  it('does not allow a studentId filter to bypass visibility', async () => {
    const res = await request(app)
      .get(`/api/v1/interventions?studentId=${hiddenStudentId}`)
      .set({ Authorization: `Bearer ${token}` })
    expect(res.status).toBe(200)
    expect(res.body.data).toHaveLength(0)
  })

  it('limits follow-ups to students in the staff member visibility scope', async () => {
    const res = await request(app).get('/api/v1/followups').set({ Authorization: `Bearer ${token}` })
    expect(res.status).toBe(200)
    expect(res.body.data).toHaveLength(1)
  })

  it('limits recognition plans to students in the staff member visibility scope', async () => {
    const res = await request(app).get('/api/v1/recognition/plans').set({ Authorization: `Bearer ${token}` })
    expect(res.status).toBe(200)
    expect(res.body.data.map((item: { title: string }) => item.title)).toEqual(['Visible plan'])
  })

  it('limits watchlist results and prevents removing an entry for an invisible student', async () => {
    const list = await request(app).get('/api/v1/watchlist').set({ Authorization: `Bearer ${token}` })
    expect(list.status).toBe(200)
    expect(list.body.data).toHaveLength(1)

    const remove = await request(app)
      .post(`/api/v1/watchlist/${hiddenWatchlistId}/remove`)
      .set({ Authorization: `Bearer ${token}` })
      .send({ reason: 'Unauthorized scope test' })
    expect(remove.status).toBe(403)
  })

  it('does not expose follow-ups for invisible students in risk escalations', async () => {
    const res = await request(app).get('/api/v1/risk/escalations').set({ Authorization: `Bearer ${token}` })
    expect(res.status).toBe(200)
    const names = res.body.data.upcomingFollowUps.map((item: { studentId: { fullName: string } }) => item.studentId.fullName)
    expect(names).toEqual(['Visible Student'])
  })
})
