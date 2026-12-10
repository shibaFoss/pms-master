import { call, getCurrentProperty, uploadTo } from "../../lib/api"

/** Shapes returned by pms_master.settings / pms_master.staff - the settings hub's
 *  only backend. Every write goes through a role-checked endpoint. */

export type SettingType =
  | "text" | "number" | "time" | "check" | "select" | "textarea" | "image" | "email"

export interface SettingSpec {
  key: string
  label: string
  type: SettingType
  default: unknown
  hint: string
  store: "property" | "kv" | "turnover"
  options?: string[]
  options_source?: "countries" | "timezones"
  min?: number
  max?: number
  unit?: string
}

export interface SettingsSection {
  id: string
  title: string
  description: string
  settings: SettingSpec[]
}

export interface SettingsModule {
  id: string
  title: string
  description: string
  group: "organisation" | "modules"
  toggle: boolean
  enabled: boolean
  editors: string[]
  can_edit: boolean
  related: { label: string; to: string }[]
  sections: SettingsSection[]
  values: Record<string, unknown>
}

export interface SettingsSchema {
  modules: SettingsModule[]
  enabled_modules: string[]
  is_admin: boolean
  is_it_admin: boolean
}

export const settingsSchema = () =>
  call<SettingsSchema>("pms_master.settings.settings_schema", {
    property: getCurrentProperty(),
  })

export const saveSettings = (module: string, changes: Record<string, unknown>) =>
  call<{ ok: boolean; values: Record<string, unknown>; changed?: string[]; renamed_to?: string }>(
    "pms_master.settings.save_settings",
    { property: getCurrentProperty(), module, changes },
  )

export const setModuleEnabled = (module: string, enabled: boolean) =>
  call<{ ok: boolean; modules: string[] }>("pms_master.settings.set_module_enabled", {
    property: getCurrentProperty(),
    module,
    enabled: enabled ? 1 : 0,
  })

// --- staff & access ----------------------------------------------------------

export interface RoleInfo {
  role: string
  label: string
  description: string
  assignable: boolean
  /** the hotel's own role, created in Desk */
  custom?: boolean
}

export interface StaffRow {
  user: string
  full_name: string
  email: string
  enabled: number | boolean
  roles: string[]
  /** null = every property */
  properties: string[] | null
  phone?: string
  last_login: string | null
  last_active: string | null
  pin: "set" | "none" | "reset"
  is_self: boolean
  editable: boolean
  job_title?: string
  user_image?: string | null
}

export interface StaffInput {
  email: string
  full_name: string
  job_title: string
  roles: string[]
  properties: string[] | null
  enabled: boolean
  send_welcome: boolean
  phone?: string
  user_image?: string | null
  /** New staff only; sent securely, never read back. */
  password?: string
}

export const staffRoles = () => call<RoleInfo[]>("pms_master.staff.staff_roles")

export const listStaff = () =>
  call<StaffRow[]>("pms_master.staff.list_staff", { property: getCurrentProperty() })

export const uploadStaffImage = async (file: File): Promise<string> => {
  const uploaded = await uploadTo("pms_master.staff.upload_staff_image", file, {
    property: getCurrentProperty(),
  })
  return uploaded.file_url
}

export const saveStaff = (s: StaffInput) =>
  call("pms_master.staff.save_staff", {
    property: getCurrentProperty(),
    email: s.email,
    full_name: s.full_name,
    job_title: s.job_title,
    roles: s.roles,
    properties: s.properties ?? "all",
    enabled: s.enabled ? 1 : 0,
    phone: s.phone,
    user_image: s.user_image === undefined ? undefined : s.user_image ?? "",
    password: s.password || undefined,
    send_welcome: s.send_welcome && !s.password ? 1 : 0,
  })

export const resetCashierPin = (user: string) =>
  call("pms_master.api.reset_cashier_pin", { user })
