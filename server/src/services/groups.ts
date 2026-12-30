import { randomBytes } from 'node:crypto'
import { COLLECTIONS, type Database } from '../db.js'
import { Errors } from '../lib/errors.js'
import { findUserByEmail } from './auth.js'

export type GroupRole = 'owner' | 'admin' | 'editor' | 'reviewer' | 'viewer'
export const GROUP_ROLES: readonly GroupRole[] = ['owner', 'admin', 'editor', 'reviewer', 'viewer']

export type GroupMember = {
  userId: string
  email: string
  role: GroupRole
  joinedAt: string
}

export type GroupDoc = {
  _id: string
  name: string
  ownerId: string
  /** group shares are also visible to every device on the LAN */
  lanVisible: boolean
  members: GroupMember[]
  createdAt: string
  updatedAt: string
}

export type PublicGroup = {
  id: string
  name: string
  ownerId: string
  lanVisible: boolean
  role: GroupRole
  members: GroupMember[]
  createdAt: string
  updatedAt: string
}

export function toPublicGroup(doc: GroupDoc, userId: string): PublicGroup {
  const mine = doc.members.find((m) => m.userId === userId)
  return {
    id: doc._id,
    name: doc.name,
    ownerId: doc.ownerId,
    lanVisible: doc.lanVisible === true,
    role: mine?.role ?? 'viewer',
    members: doc.members,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  }
}

function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') throw Errors.badRequest('invalid_name', '工作组名称不能为空')
  const name = raw.trim()
  if (!name || name.length > 60)
    throw Errors.badRequest('invalid_name', '工作组名称需为 1~60 个字符')
  return name
}

export async function listUserGroups(db: Database, userId: string): Promise<GroupDoc[]> {
  // low volume: scan groups and filter membership in memory
  const all = await db.query<GroupDoc>(COLLECTIONS.groups, { limit: 1000 })
  return all.filter((group) => group.members.some((member) => member.userId === userId))
}

export async function getGroupForMember(
  db: Database,
  groupId: string,
  userId: string,
): Promise<GroupDoc> {
  const group = await db.get<GroupDoc>(COLLECTIONS.groups, groupId)
  if (!group) throw Errors.notFound('工作组不存在')
  if (!group.members.some((member) => member.userId === userId)) {
    throw Errors.forbidden('你不是该工作组成员')
  }
  return group
}

function assertManager(group: GroupDoc, actorId: string): GroupMember {
  const actor = group.members.find((member) => member.userId === actorId)
  if (!actor || (actor.role !== 'owner' && actor.role !== 'admin')) {
    throw Errors.forbidden('只有所有者或管理员可以管理工作组')
  }
  return actor
}

export async function createGroup(
  db: Database,
  user: { userId: string; email: string },
  input: { name: unknown; lanVisible?: unknown },
): Promise<GroupDoc> {
  const now = new Date().toISOString()
  const doc: GroupDoc = {
    _id: 'g_' + randomBytes(8).toString('hex'),
    name: cleanName(input.name),
    ownerId: user.userId,
    lanVisible: input.lanVisible === true,
    members: [{ userId: user.userId, email: user.email, role: 'owner', joinedAt: now }],
    createdAt: now,
    updatedAt: now,
  }
  await db.insert(COLLECTIONS.groups, doc)
  return doc
}

export async function updateGroup(
  db: Database,
  groupId: string,
  actorId: string,
  patch: { name?: unknown; lanVisible?: unknown },
): Promise<GroupDoc> {
  const group = await getGroupForMember(db, groupId, actorId)
  assertManager(group, actorId)
  const next: GroupDoc = { ...group }
  if (patch.name !== undefined) next.name = cleanName(patch.name)
  if (patch.lanVisible !== undefined) next.lanVisible = patch.lanVisible === true
  next.updatedAt = new Date().toISOString()
  await db.update(COLLECTIONS.groups, groupId, {
    name: next.name,
    lanVisible: next.lanVisible,
    updatedAt: next.updatedAt,
  })
  return next
}

export async function addGroupMember(
  db: Database,
  groupId: string,
  actorId: string,
  input: { email: unknown; role?: unknown },
): Promise<GroupDoc> {
  const group = await getGroupForMember(db, groupId, actorId)
  const actor = assertManager(group, actorId)
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
  if (!email) throw Errors.badRequest('invalid_email', '请输入成员邮箱')
  const role = (typeof input.role === 'string' ? input.role : 'editor') as GroupRole
  if (!GROUP_ROLES.includes(role) || role === 'owner') {
    throw Errors.badRequest('invalid_role', '成员角色只能是 admin / editor / reviewer / viewer')
  }
  if (actor.role === 'admin' && role === 'admin') {
    throw Errors.forbidden('管理员不能添加其他管理员')
  }
  const target = await findUserByEmail(db, email)
  if (!target) throw Errors.notFound('该邮箱尚未注册 EasyOffice 账号')
  const existing = group.members.find((member) => member.userId === target._id)
  if (existing) {
    if (existing.role === 'owner') throw Errors.forbidden('不能修改所有者角色')
    if (actor.role === 'admin' && existing.role === 'admin')
      throw Errors.forbidden('管理员不能修改其他管理员')
    existing.role = role
  } else {
    group.members.push({
      userId: target._id,
      email: target.email,
      role,
      joinedAt: new Date().toISOString(),
    })
  }
  group.updatedAt = new Date().toISOString()
  await db.update(COLLECTIONS.groups, groupId, {
    members: group.members,
    updatedAt: group.updatedAt,
  })
  return group
}

export async function setGroupMemberRole(
  db: Database,
  groupId: string,
  actorId: string,
  targetUserId: string,
  roleRaw: GroupRole,
): Promise<GroupDoc> {
  const group = await getGroupForMember(db, groupId, actorId)
  const actor = assertManager(group, actorId)
  if (!GROUP_ROLES.includes(roleRaw) || roleRaw === 'owner') {
    throw Errors.badRequest('invalid_role', '成员角色只能是 admin / editor / reviewer / viewer')
  }
  const target = group.members.find((member) => member.userId === targetUserId)
  if (!target) throw Errors.notFound('成员不存在')
  if (target.role === 'owner') throw Errors.forbidden('不能修改所有者角色')
  if (actor.role === 'admin' && (roleRaw === 'admin' || target.role === 'admin')) {
    throw Errors.forbidden('管理员不能修改管理员角色')
  }
  target.role = roleRaw
  group.updatedAt = new Date().toISOString()
  await db.update(COLLECTIONS.groups, groupId, {
    members: group.members,
    updatedAt: group.updatedAt,
  })
  return group
}

export async function removeGroupMember(
  db: Database,
  groupId: string,
  actorId: string,
  targetUserId: string,
): Promise<GroupDoc> {
  const group = await getGroupForMember(db, groupId, actorId)
  const target = group.members.find((member) => member.userId === targetUserId)
  if (!target) throw Errors.notFound('成员不存在')
  if (target.role === 'owner') throw Errors.forbidden('不能移除所有者')
  if (actorId !== targetUserId) {
    const actor = assertManager(group, actorId)
    if (actor.role === 'admin' && target.role === 'admin')
      throw Errors.forbidden('管理员不能移除其他管理员')
  }
  group.members = group.members.filter((member) => member.userId !== targetUserId)
  group.updatedAt = new Date().toISOString()
  await db.update(COLLECTIONS.groups, groupId, {
    members: group.members,
    updatedAt: group.updatedAt,
  })
  return group
}

export async function deleteGroup(db: Database, groupId: string, actorId: string): Promise<void> {
  const group = await getGroupForMember(db, groupId, actorId)
  if (group.ownerId !== actorId) throw Errors.forbidden('只有所有者可以删除工作组')
  await db.remove(COLLECTIONS.groups, groupId)
}
