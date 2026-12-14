# `@uta/adapter-web`

Playwright `DeviceDriver` for Chromium/Chrome/Firefox/WebKit.

## Modules

| File | Role |
|---|---|
| `WebDriver.ts` | Lifecycle, observe, perform, tabs |
| `domSnapshot.ts` | Accessibility tree → `UiNode` |
| `captcha.ts` | CAPTCHA / bot-challenge detection |
| `dismissOverlay.ts` | Safe overlay / interstitial dismiss script |
| `pageErrors.ts` | Transient vs fatal `pageerror` classification |
| `extractData.ts` | Structured CSS extraction |
| `urlGuard.ts` | SSRF / DNS-rebinding checks |

Depends only on `@uta/core`. Constructed from `apps/cli` / `apps/mcp` composition roots.
