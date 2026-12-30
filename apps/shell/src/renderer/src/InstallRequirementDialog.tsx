import { createPortal } from 'react-dom'

/**
 * Shown when installing an image runtime or model fails. Explains the host
 * prerequisites (VC runtime, Vulkan driver / CPU fallback, disk space, network)
 * next to the raw error, instead of leaving only a one-line notice.
 */
export function InstallRequirementDialog({
  title = '安装失败，请检查运行环境',
  error,
  onClose,
}: {
  title?: string
  error: string
  onClose: () => void
}): React.JSX.Element {
  return createPortal(
    <div
      className="set-video-test-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="set-video-test-dialog set-install-requirement-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="set-video-test-head">
          <div>
            <h3>{title}</h3>
            <p className="set-llm-note">
              安装图片运行环境或模型权重失败，请先确认以下系统与网络条件。
            </p>
          </div>
          <button type="button" className="set-video-test-close" onClick={onClose}>
            关闭
          </button>
        </div>
        <div className="set-video-test-body">
          <div className="set-install-requirement-error">
            <strong>错误信息</strong>
            <pre>{error}</pre>
          </div>
          <h4 className="set-install-requirement-title">安装要求</h4>
          <ul className="set-install-requirement-list">
            <li>
              Windows 10 / 11 64 位；Apple 芯片 Mac 上的 Windows 虚拟机建议使用 ARM64 安装包，x64
              包在 ARM Windows 上依赖模拟，可能影响 Vulkan 与性能。
            </li>
            <li>
              Microsoft Visual C++ 2015–2022 Redistributable (x64)。新版安装包已随包附带 VC
              运行库；如仍提示缺少 DLL，请安装官方运行库后重试。
            </li>
            <li>
              支持 Vulkan 的显卡驱动。没有 Vulkan 时会自动回退到 CPU
              后端（较慢）；更新显卡驱动通常可以开启 GPU 加速。
            </li>
            <li>
              图片运行环境（sd-server）约 100 MB，图片生成模型（SD1.5）约 1.5
              GB；请保证安装盘/模型目录有足够空闲空间。
            </li>
            <li>
              能访问模型下载源（ModelScope、hf-mirror、HuggingFace）或
              GitHub；网络不可达时请切换下载源或使用代理后重试。
            </li>
          </ul>
          <p className="set-llm-note">
            满足以上条件后，回到设置页重新点击下载/启动即可。如果错误里出现具体的退出码（如
            0xC0000135），请先安装对应的运行库。
          </p>
        </div>
        <div className="set-video-test-footer">
          <button type="button" className="set-btn primary" onClick={onClose}>
            知道了
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
