export type ContactItem = {
  userId: string
  email: string
  since: string
}

export type ContactRequestItem = {
  id: string
  direction: 'incoming' | 'outgoing'
  fromEmail: string
  toEmail: string
  message: string
  createdAt: string
}

export type ContactOverview = {
  contacts: ContactItem[]
  incoming: ContactRequestItem[]
  outgoing: ContactRequestItem[]
}

export type ContactOverviewResult = {
  loggedIn: boolean
  email?: string
  userId?: string
  error?: string
  overview: ContactOverview
}

export type ContactActionResult = {
  ok: boolean
  message: string
}

export type LlmShareItem = {
  id: string
  ownerId?: string
  name: string
  provider: string
  model: string
  endpoint?: string
  note?: string
  enabled: boolean
  contactAll: boolean
  updatedAt: string
}

export type LlmShareListResult = {
  ok: boolean
  loggedIn: boolean
  message?: string
  items: LlmShareItem[]
}

export type ContactSharesResult = {
  ok: boolean
  message?: string
  contact?: { userId: string; email: string }
  llmShares: LlmShareItem[]
}

export type LlmShareInput = {
  name: string
  model: string
  provider?: string
  endpoint?: string
  note?: string
  contactAll?: boolean
}

export type LlmSharePatch = {
  name?: string
  model?: string
  provider?: string
  endpoint?: string
  note?: string
  enabled?: boolean
  contactAll?: boolean
}

export const SERVICE_CONTACT_CHANNELS = {
  getContacts: 'service-contacts:get',
  sendRequest: 'service-contacts:send-request',
  acceptRequest: 'service-contacts:accept-request',
  rejectRequest: 'service-contacts:reject-request',
  removeContact: 'service-contacts:remove-contact',
  listLlmShares: 'service-contacts:list-llm',
  createLlmShare: 'service-contacts:create-llm',
  updateLlmShare: 'service-contacts:update-llm',
  deleteLlmShare: 'service-contacts:delete-llm',
  getContactShares: 'service-contacts:get-shares',
} as const
