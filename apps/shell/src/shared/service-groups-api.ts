export type ServiceGroupRole = 'owner' | 'admin' | 'editor' | 'reviewer' | 'viewer'

export const SERVICE_GROUP_ROLES: readonly ServiceGroupRole[] = [
  'owner',
  'admin',
  'editor',
  'reviewer',
  'viewer',
]

export type ServiceGroupMember = {
  userId: string
  email: string
  role: ServiceGroupRole
  joinedAt: string
}

export type ServiceGroup = {
  id: string
  name: string
  ownerId: string
  lanVisible: boolean
  /** the logged-in user's role in this group */
  role: ServiceGroupRole
  members: ServiceGroupMember[]
  createdAt: string
  updatedAt: string
}

export type ServiceGroupList = {
  loggedIn: boolean
  email?: string
  userId?: string
  groups: ServiceGroup[]
  error?: string
}

export type ServiceGroupResult = {
  ok: boolean
  message: string
  group?: ServiceGroup
  list?: ServiceGroupList
}

export type ServiceGroupUpdate = {
  name?: string
  lanVisible?: boolean
}

export const SERVICE_GROUP_CHANNELS = {
  list: 'service-groups:list',
  create: 'service-groups:create',
  update: 'service-groups:update',
  remove: 'service-groups:remove',
  addMember: 'service-groups:add-member',
  setMemberRole: 'service-groups:set-member-role',
  removeMember: 'service-groups:remove-member',
} as const
