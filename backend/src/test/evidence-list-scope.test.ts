import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import mongoose from 'mongoose'
import { createApp } from '../app.js'
import { connectDatabase, disconnectDatabase } from '../config/db.js'
import { hashPassword } from '../services/auth.service.js'
import { seedRbac } from '../services/seed.service.js'
import { Role, RolePermission, User, UserRole } from '../models/core.js'
import { Evidence, SafeguardingCase } from '../models/governance.js'

const PASSWORD = 'EvidenceScope2026'
let app: Express
let token = ''
let privateEvidenceId = ''

async function login(email: string) {
  const res = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD })
  expect(res.status).toBe(200)
  return res.body.data.accessToken as string
}

beforeAll(async () => {
  app = createApp()
  await connectDatabase()
  await mongoose.connection.dropDatabase()
  await seedRbac()

  const reporter = await User.create({
    name: 'Case Reporter', email: 'case-reporter@test.rw',
    passwordHash: await hashPassword(PASSWORD), emailVerified: true, status: 'active',
  })
  const viewer = await User.create({
    name: 'Evidence Viewer', email: 'evidence-viewer@test.rw',
    passwordHash: await hashPassword(PASSWORD), emailVerified: true, status: 'active',
  })
  const role = await Role.create({
    key: 'EVIDENCE_SCOPE_TEST', name: 'Evidence scope test', description: 'Test-only evidence visibility', isSystem: false,
  })
  await UserRole.create({ userId: viewer._id, roleId: role._id, assignedAt: new Date() })
  await RolePermission.insertMany(['evidence.view', 'evidence.review', 'safeguarding.view'].map((permission) => ({ roleId: role._id, permission })))

  const caseDoc = await SafeguardingCase.create({
    caseNumber: 'SAFE-SCOPE-001',
    category: 'protection',
    severity: 'high',
    reportedBy: reporter._id,
    assignedTo: reporter._id,
    narrative: 'Confidential case narrative for access-control regression testing.',
  })
  const general = await Evidence.create({
    fileName: 'general-test.pdf',
    originalName: 'general-test.pdf',
    mimeType: 'application/pdf',
    size: 120,
    sha256: 'a'.repeat(64),
    storagePath: '/tmp/general-test.pdf',
    classification: 'confidential',
    uploadedBy: reporter._id,
    linkedType: 'general',
    reviewStatus: 'pending',
    encrypted: true,
    scanStatus: 'clean',
  })
  const privateEvidence = await Evidence.create({
    fileName: 'safeguarding-test.pdf',
    originalName: 'safeguarding-test.pdf',
    mimeType: 'application/pdf',
    size: 180,
    sha256: 'b'.repeat(64),
    storagePath: '/tmp/safeguarding-test.pdf',
    classification: 'confidential',
    uploadedBy: reporter._id,
    linkedType: 'safeguarding',
    linkedId: caseDoc._id,
    reviewStatus: 'pending',
    encrypted: true,
    scanStatus: 'clean',
  })
  expect(general).toBeTruthy()
  privateEvidenceId = String(privateEvidence._id)
  token = await login(viewer.email)
})

afterAll(async () => {
  await mongoose.connection.dropDatabase().catch(() => undefined)
  await disconnectDatabase()
})

describe('evidence linked-record authorization', () => {
  it('hides evidence linked to safeguarding cases the viewer is not assigned to', async () => {
    const res = await request(app).get('/api/v1/evidence').set({ Authorization: `Bearer ${token}` })
    expect(res.status).toBe(200)
    expect(res.body.data).toHaveLength(1)
    expect(res.body.data[0].linkedType).toBe('general')
  })

  it('rejects direct access to evidence linked to an inaccessible safeguarding case', async () => {
    const res = await request(app)
      .get(`/api/v1/evidence/${privateEvidenceId}`)
      .set({ Authorization: `Bearer ${token}` })
    expect(res.status).toBe(403)
  })

  it('blocks access-log and review actions for inaccessible linked evidence', async () => {
    const accessLog = await request(app)
      .get(`/api/v1/evidence/${privateEvidenceId}/access`)
      .set({ Authorization: `Bearer ${token}` })
    expect(accessLog.status).toBe(403)

    const review = await request(app)
      .post(`/api/v1/evidence/${privateEvidenceId}/review`)
      .set({ Authorization: `Bearer ${token}` })
      .send({ status: 'reviewed', notes: 'Should not be permitted' })
    expect(review.status).toBe(403)
  })

  it('does not let a linkedType filter reveal hidden safeguarding evidence', async () => {
    const res = await request(app)
      .get('/api/v1/evidence?linkedType=safeguarding')
      .set({ Authorization: `Bearer ${token}` })
    expect(res.status).toBe(200)
    expect(res.body.data).toHaveLength(0)
  })
})
