export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export function errorBody(code: string, message: string) {
  return { error: { code, message } }
}

export const Errors = {
  badRequest: (code: string, message: string) => new ApiError(400, code, message),
  unauthorized: (message = '请先登录') => new ApiError(401, 'unauthorized', message),
  forbidden: (message = '无权访问') => new ApiError(403, 'forbidden', message),
  notFound: (message = '资源不存在') => new ApiError(404, 'not_found', message),
  conflict: (code: string, message: string) => new ApiError(409, code, message),
  rateLimited: (message = '请求过于频繁，请稍后再试') => new ApiError(429, 'rate_limited', message),
}
