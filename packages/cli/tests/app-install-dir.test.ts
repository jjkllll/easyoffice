import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { appBinaryForResources } from '../src/resources'

describe('appBinaryForResources', () => {
  it('finds the app in a custom Windows install directory', () => {
    expect(appBinaryForResources(join('D:\\Apps\\EasyOffice', 'resources'), 'win32')).toBe(
      join('D:\\Apps\\EasyOffice', 'EasyOffice.exe'),
    )
  })

  it('resolves the same binary for the default Windows install directory', () => {
    const localAppData = 'C:\\Users\\test\\AppData\\Local'
    const resources = join(localAppData, 'Programs', 'EasyOffice', 'resources')
    expect(appBinaryForResources(resources, 'win32')).toBe(
      join(localAppData, 'Programs', 'EasyOffice', 'EasyOffice.exe'),
    )
  })

  it('finds the app in a custom macOS bundle location', () => {
    expect(
      appBinaryForResources(join('/Volumes/Work/EasyOffice.app/Contents/Resources'), 'darwin'),
    ).toBe(join('/Volumes/Work/EasyOffice.app/Contents/MacOS/EasyOffice'))
  })

  it('finds the app in a custom Linux prefix', () => {
    expect(appBinaryForResources(join('/opt/easyoffice-custom/resources'), 'linux')).toBe(
      join('/opt/easyoffice-custom/easyoffice'),
    )
  })
})
