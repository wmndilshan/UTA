export {
  WebDriver,
  type WebDriverOptions,
  detectWebCaptcha,
  type CaptchaDetectionResult,
  CAPTCHA_URL_PATTERNS,
  CAPTCHA_TITLE_PATTERNS,
  CAPTCHA_TEXT_PATTERNS,
} from "./WebDriver"
export { captureDomSnapshot, ID_ATTRIBUTE } from "./domSnapshot"
export { DISMISS_OVERLAY_SCRIPT } from "./dismissOverlay"
export { classifyPageError, formatPageError, type PageErrorKind } from "./pageErrors"
export { captureViewport } from "./captureViewport"
export { isNavigationError } from "./navigationError"
export { humanType } from "./humanType"
export {
  extractDataFromPage,
  MAX_EXTRACT_ITEMS,
  MAX_FIELD_CHARS,
  type ExtractDataRequest,
  type ExtractDataResult,
  type ExtractFieldSpec,
} from "./extractData"
export {
  assertSafeUrl,
  assertSafeUrlResolved,
  isLocalOrPrivateHost,
  isPrivateAddress,
  isPrivateIPv4,
  isPrivateIPv6,
  trustedHostsForTarget,
} from "./urlGuard"
