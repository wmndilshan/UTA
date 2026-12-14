import { z } from "zod"

const Platform = z.enum(["web", "android", "ios"])

export const ScreenInfo = z.object({
  name: z.string(),
  platform: Platform,
  kind: z.enum(["page", "component", "activity", "fragment", "composable", "layout", "view"]),
  file: z.string(),
  line: z.number().int().optional(),
  route: z.string().optional(),
})
export type ScreenInfo = z.infer<typeof ScreenInfo>

export const RouteInfo = z.object({
  path: z.string(),
  platform: Platform,
  component: z.string().optional(),
  file: z.string(),
  line: z.number().int().optional(),
  /** Has :params / [segments]; needs data before it can be visited. */
  dynamic: z.boolean(),
  /** HTTP method when extracted from Express/Fastify/Koa style handlers. */
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD", "ALL"]).optional(),
})
export type RouteInfo = z.infer<typeof RouteInfo>

export const ElementInfo = z.object({
  platform: Platform,
  testId: z.string().optional(),
  label: z.string().optional(),
  role: z.enum(["button", "input", "link", "text", "toggle", "other"]).default("other"),
  screen: z.string().optional(),
  file: z.string(),
  line: z.number().int().optional(),
})
export type ElementInfo = z.infer<typeof ElementInfo>

export const FormInfo = z.object({
  platform: Platform,
  screen: z.string().optional(),
  file: z.string(),
  line: z.number().int().optional(),
  fields: z.array(z.object({
    name: z.string().optional(),
    type: z.string().optional(),
    label: z.string().optional(),
    testId: z.string().optional(),
    required: z.boolean().optional(),
  })),
  submit: z.object({ label: z.string().optional(), testId: z.string().optional() }).optional(),
})
export type FormInfo = z.infer<typeof FormInfo>

export const NavEdge = z.object({
  platform: Platform,
  from: z.string().optional(),
  to: z.string(),
  file: z.string(),
  line: z.number().int().optional(),
})
export type NavEdge = z.infer<typeof NavEdge>

export const AppModel = z.object({
  root: z.string(),
  platforms: z.array(Platform),
  android: z.object({
    packageName: z.string().optional(),
    launcherActivity: z.string().optional(),
    activities: z.array(z.string()),
    deepLinks: z.array(z.string()),
  }).optional(),
  screens: z.array(ScreenInfo),
  routes: z.array(RouteInfo),
  elements: z.array(ElementInfo),
  forms: z.array(FormInfo),
  navEdges: z.array(NavEdge),
  /** file → symbols it declares; feeds the impact graph */
  declarations: z.record(z.array(z.string())),
  /** file → files it imports or references */
  references: z.record(z.array(z.string())),
  skipped: z.array(z.object({ file: z.string(), reason: z.string() })),
})
export type AppModel = z.infer<typeof AppModel>

export interface FileFacts {
  screens: ScreenInfo[]
  routes: RouteInfo[]
  elements: ElementInfo[]
  forms: FormInfo[]
  navEdges: NavEdge[]
  declarations: string[]
  imports: string[]
}

export function emptyFacts(): FileFacts {
  return { screens: [], routes: [], elements: [], forms: [], navEdges: [], declarations: [], imports: [] }
}
