/**
 * System font location moved to @easyoffice/font-metrics (shared with the docs
 * metrics pipeline); re-exported here to keep pdf-main import paths stable.
 */
export {
  findFontCovering,
  findSystemFont,
  installedFamilies,
  isTruetype,
} from '@easyoffice/font-metrics'
