import { useEffect, useMemo, useRef, useState } from 'react'
import { NavLink } from 'react-router-dom'
import {
  Activity,
  ArrowUpRight,
  Bell,
  BedDouble,
  BookOpenCheck,
  CalendarCheck2,
  CalendarDays,
  ClipboardList,
  CloudOff,
  Database,
  FileText,
  FolderLock,
  GraduationCap,
  HeartHandshake,
  Home,
  LayoutDashboard,
  LogOut,
  MoreHorizontal,
  Search,
  Settings2,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Users,
  UserCog,
  UserRound,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useAuth } from '../../lib/auth'
import { useI18n } from '../../lib/i18n'
import { cn } from '../../lib/utils'
import { Input } from '../ui'

type NavItem = {
  to: string
  label: string
  icon: LucideIcon
  permission?: string | string[]
}

const STAFF_BOTTOM_ITEMS: NavItem[] = [
  { to: '/', label: 'nav.dashboard', icon: LayoutDashboard },
  { to: '/students', label: 'nav.students', icon: GraduationCap, permission: 'students.view' },
  { to: '/incidents/new', label: 'nav.incidents', icon: ClipboardList, permission: 'incidents.create' },
  { to: '/communications', label: 'nav.communications', icon: Bell, permission: 'notifications.view' },
]

const PARENT_BOTTOM_ITEMS: NavItem[] = [
  { to: '/portal', label: 'nav.portal', icon: Home },
  { to: '/communications', label: 'nav.communications', icon: Bell, permission: 'notifications.view' },
  { to: '/profile', label: 'nav.profile', icon: UserRound },
]

const MORE_MENU_ITEMS: NavItem[] = [
  { to: '/students', label: 'nav.students', icon: GraduationCap, permission: 'students.view' },
  { to: '/promotions', label: 'nav.promotions', icon: ArrowUpRight, permission: 'students.view' },
  { to: '/attendance', label: 'nav.attendance', icon: CalendarCheck2, permission: 'attendance.view' },
  { to: '/boarding', label: 'nav.boarding', icon: BedDouble, permission: 'boarding.view' },
  { to: '/welfare', label: 'nav.welfare', icon: HeartHandshake, permission: ['welfare.view', 'welfare.refer', 'detention.view'] },
  { to: '/incidents', label: 'nav.incidents', icon: ClipboardList, permission: 'incidents.view' },
  { to: '/discipline/bulk', label: 'nav.bulk', icon: Users, permission: 'marks.view' },
  { to: '/approvals', label: 'nav.approvals', icon: ShieldCheck, permission: ['incidents.review', 'marks.adjust.approve', 'letters.approve', 'appeals.decide', 'investigations.decide', 'safeguarding.escalate'] },
  { to: '/risk', label: 'nav.risk', icon: ShieldAlert, permission: 'risk.view' },
  { to: '/safeguarding', label: 'nav.safeguarding', icon: ShieldAlert, permission: 'safeguarding.view' },
  { to: '/investigations', label: 'nav.investigations', icon: Activity, permission: 'investigations.view' },
  { to: '/appeals', label: 'nav.appeals', icon: FileText, permission: 'appeals.view' },
  { to: '/evidence', label: 'nav.evidence', icon: FolderLock, permission: 'evidence.view' },
  { to: '/policies', label: 'nav.policies', icon: BookOpenCheck, permission: 'policies.view' },
  { to: '/meetings', label: 'nav.meetings', icon: CalendarDays, permission: 'meetings.view' },
  { to: '/reports', label: 'nav.reports', icon: FileText, permission: 'reports.view' },
  { to: '/drafts', label: 'nav.drafts', icon: CloudOff, permission: 'incidents.create' },
  { to: '/structure', label: 'nav.structure', icon: Users, permission: ['classes.view', 'academic_years.manage', 'dormitories.view'] },
  { to: '/users', label: 'nav.users', icon: UserCog, permission: 'users.view' },
  { to: '/data-protection', label: 'nav.data', icon: Shield, permission: 'data_protection.view' },
  { to: '/audit', label: 'nav.audit', icon: Database, permission: 'audit.view' },
  { to: '/monitoring', label: 'nav.monitoring', icon: Activity, permission: 'system.monitor' },
  { to: '/settings', label: 'nav.settings', icon: Settings2, permission: 'settings.manage' },
]

const PARENT_MORE_ITEMS: NavItem[] = [
  { to: '/portal', label: 'nav.portal', icon: Home },
  { to: '/communications', label: 'nav.communications', icon: Bell, permission: 'notifications.view' },
  { to: '/profile', label: 'nav.profile', icon: UserRound },
]

export function MobileBottomNav() {
  const { me, has, logout } = useAuth()
  const { t } = useI18n()
  const [moreOpen, setMoreOpen] = useState(false)
  const [search, setSearch] = useState('')
  const moreDialogRef = useRef<HTMLElement>(null)

  const isParent = Boolean(me?.roles.includes('PARENT') && !me?.roles.some((role) =>
    ['ADMIN', 'HEADTEACHER', 'TEACHER', 'DEPUTY_DISCIPLINE'].includes(role),
  ))

  const bottomItems = (isParent ? PARENT_BOTTOM_ITEMS : STAFF_BOTTOM_ITEMS)
    .filter((item) => !item.permission || has(item.permission))
  const allMoreItems = (isParent ? PARENT_MORE_ITEMS : MORE_MENU_ITEMS)
    .filter((item) => !item.permission || has(item.permission))
  const normalizedSearch = search.trim().toLowerCase()
  const moreItems = useMemo(() => {
    if (!normalizedSearch) return allMoreItems
    return allMoreItems.filter((item) =>
      t(item.label).toLowerCase().includes(normalizedSearch) || item.to.toLowerCase().includes(normalizedSearch),
    )
  }, [allMoreItems, normalizedSearch, t])

  useEffect(() => {
    if (!moreOpen) return
    const previousFocus = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMoreOpen(false)
        return
      }
      if (event.key !== 'Tab') return
      const focusable = Array.from(
        moreDialogRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((element) => element.offsetParent !== null)
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown)
    moreDialogRef.current?.querySelector<HTMLElement>('input, button, [href]')?.focus()
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = previousOverflow
      previousFocus?.focus()
    }
  }, [moreOpen])

  return (
    <>
      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-white/95 backdrop-blur-md dark:border-[#1f2f49] dark:bg-[#081426]/95 lg:hidden"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="mx-auto flex h-16 max-w-xl items-stretch justify-around px-1">
          {bottomItems.slice(0, 4).map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              aria-label={t(item.label)}
              className={({ isActive: active }) => cn(
                'flex min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-lg px-1 text-[10px] font-semibold transition-colors',
                active ? 'text-brand-600 dark:text-brand-300' : 'text-slate-500 dark:text-slate-400',
              )}
            >
              {({ isActive: active }) => (
                <>
                  <item.icon className={cn('h-5 w-5', active && 'stroke-[2.5]')} />
                  <span className="max-w-full truncate">{t(item.label)}</span>
                </>
              )}
            </NavLink>
          ))}
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            aria-label="Open more navigation options"
            aria-expanded={moreOpen}
            className={cn(
              'flex min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-lg px-1 text-[10px] font-semibold transition-colors',
              moreOpen ? 'text-brand-600 dark:text-brand-300' : 'text-slate-500 dark:text-slate-400',
            )}
          >
            <MoreHorizontal className="h-5 w-5" />
            <span>More</span>
          </button>
        </div>
      </nav>

      {moreOpen && (
        <div className="fixed inset-0 z-[60] flex lg:hidden" role="presentation">
          <button
            type="button"
            className="absolute inset-0 bg-navy-950/60 backdrop-blur-sm"
            onClick={() => setMoreOpen(false)}
            aria-label="Close navigation menu"
          />
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="mobile-more-title"
            ref={moreDialogRef}
            className="relative ml-auto flex h-full w-full max-w-md flex-col bg-white shadow-lift dark:bg-[#101a2c]"
          >
            <div className="flex items-center justify-between border-b border-line px-5 py-4 dark:border-[#1f2f49]">
              <div>
                <h2 id="mobile-more-title" className="text-base font-semibold text-slate-900 dark:text-white">More</h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">All available ConductNexus modules</p>
              </div>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                className="grid h-10 w-10 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/5"
                aria-label="Close menu"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="px-4 py-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <Input
                  className="pl-9"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search menu…"
                  aria-label="Search navigation"
                />
              </div>
            </div>

            <nav aria-label="All modules" className="flex-1 space-y-1 overflow-y-auto px-4 pb-5">
              {moreItems.length === 0 ? (
                <p className="px-3 py-4 text-sm text-slate-500">No matching modules.</p>
              ) : moreItems.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.to === '/'}
                  onClick={() => setMoreOpen(false)}
                  className={({ isActive: active }) => cn(
                    'flex min-h-11 items-center gap-3 rounded-xl px-3 py-3 text-sm font-medium transition-colors',
                    active
                      ? 'bg-brand-50 text-brand-700 dark:bg-brand-900/40 dark:text-brand-200'
                      : 'text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-white/5',
                  )}
                >
                  <item.icon className="h-5 w-5 shrink-0" />
                  <span className="truncate">{t(item.label)}</span>
                </NavLink>
              ))}
            </nav>

            <div className="border-t border-line px-4 py-4 dark:border-[#26374f]" style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}>
              <NavLink
                to="/profile"
                onClick={() => setMoreOpen(false)}
                className="mb-2 flex min-h-11 items-center gap-3 rounded-xl px-3 py-2 text-sm text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-white/5"
              >
                <UserRound className="h-5 w-5" /> My profile
              </NavLink>
              <button
                type="button"
                onClick={async () => {
                  setMoreOpen(false)
                  await logout()
                }}
                className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30"
              >
                <LogOut className="h-5 w-5" /> {t('action.signOut')}
              </button>
            </div>
          </section>
        </div>
      )}
    </>
  )
}
