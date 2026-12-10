import { useT } from "../../lib/i18n"
import { ActBanners, F, Form, LocSelect, SectionHead, Table, useAct, useFormState, type InventoryCtx } from "./shared"
import { Input, Select } from "../../components/ui/input"

export default function Masters(ctx: InventoryCtx) {
  const { t } = useT()
  const { f, set } = useFormState()
  const { msg, err, act } = useAct(() => ctx.reloadMasters())

  const canCats = ctx.allowed("Inventory Item", "manage_categories", ["Hotel Admin", "System Manager", "Storekeeper"])
  const canLocs = ctx.allowed("Inventory Item", "manage_locations", ["Hotel Admin", "System Manager", "Storekeeper"])
  const canUoms = ctx.canManage

  return (
    <div className="space-y-4">
      <SectionHead title="Categories, Units & Locations">
        {t("The building blocks items are filed under, counted in, and stored at.")}
      </SectionHead>
      <ActBanners msg={msg} err={err} />
      <div className="grid gap-4 lg:grid-cols-3">
        <div>
          <h3 className="mb-2 font-semibold">{t("Categories")}</h3>
          <Table
            rows={ctx.categories}
            cols={[
              { key: "category_name", label: "Category" },
              { key: "parent_category", label: "Parent" },
              { key: "is_active", label: "Active", format: "bool" },
            ]}
            emptyText={t("No categories yet.")}
          />
        </div>
        <div>
          <h3 className="mb-2 font-semibold">{t("Units of measurement")}</h3>
          <Table
            rows={ctx.uoms}
            cols={[
              { key: "uom_code", label: "Code" },
              { key: "uom_name", label: "Unit" },
              { key: "is_base", label: "Base unit", format: "bool" },
            ]}
            emptyText={t("No units yet.")}
          />
        </div>
        <div>
          <h3 className="mb-2 font-semibold">{t("Storage locations")}</h3>
          <Table
            rows={ctx.locations}
            cols={[
              { key: "location_code", label: "Code" },
              { key: "location_name", label: "Location" },
              { key: "location_type", label: "Type" },
              { key: "department", label: "Department" },
            ]}
            emptyText={t("No locations yet.")}
          />
        </div>
      </div>

      {canCats && (
        <Form
          title={t("New category")}
          submit={t("Add category")}
          onSubmit={() =>
            void act(() =>
              ctx.post("pms_master.hotel_inventory.save_category", {
                category_name: f.cat_name,
                parent_category: f.cat_parent || null,
              }),
            )
          }
        >
          <F label={t("Category name")}>
            <Input density="sm" fluid required value={f.cat_name ?? ""} onChange={set("cat_name")} />
          </F>
          <F label={t("Parent")}>
            <Select density="sm" fluid value={f.cat_parent ?? ""} onChange={set("cat_parent")}>
              <option value="">{t("None")}</option>
              {ctx.categories.map((c) => (
                <option key={String(c.name)} value={String(c.name)}>
                  {String(c.category_name)}
                </option>
              ))}
            </Select>
          </F>
        </Form>
      )}

      {canUoms && (
        <Form
          title={t("New unit + conversion (e.g. 1 Carton = 24 Bottles)")}
          submit={t("Save unit")}
          onSubmit={() =>
            void act(async () => {
              const u = (await ctx.post("pms_master.hotel_inventory.save_uom", {
                uom_code: f.uom_code,
                uom_name: f.uom_name,
              })) as Record<string, unknown>
              if (f.conv_from && f.conv_to && f.conv_factor) {
                await ctx.post("pms_master.hotel_inventory.save_uom_conversion", {
                  from_uom: f.conv_from,
                  to_uom: f.conv_to,
                  factor: Number(f.conv_factor),
                })
              }
              return u
            })
          }
        >
          <F label={t("Unit code")}>
            <Input density="sm" fluid required value={f.uom_code ?? ""} onChange={set("uom_code")} />
          </F>
          <F label={t("Unit name")}>
            <Input density="sm" fluid required value={f.uom_name ?? ""} onChange={set("uom_name")} />
          </F>
          <F label={t("Conversion from")}>
            <Select density="sm" fluid value={f.conv_from ?? ""} onChange={set("conv_from")}>
              <option value="">{t("None")}</option>
              {ctx.uoms.map((u) => (
                <option key={String(u.name)} value={String(u.name)}>
                  {String(u.uom_name)}
                </option>
              ))}
            </Select>
          </F>
          <F label={t("Conversion to")}>
            <Select density="sm" fluid value={f.conv_to ?? ""} onChange={set("conv_to")}>
              <option value="">{t("None")}</option>
              {ctx.uoms.map((u) => (
                <option key={String(u.name)} value={String(u.name)}>
                  {String(u.uom_name)}
                </option>
              ))}
            </Select>
          </F>
          <F label={t("1 From = … To")}>
            <Input density="sm" fluid type="number" step="any" value={f.conv_factor ?? ""} onChange={set("conv_factor")} />
          </F>
        </Form>
      )}

      {canLocs && (
        <Form
          title={t("New storage location")}
          submit={t("Add location")}
          onSubmit={() =>
            void act(() =>
              ctx.post("pms_master.hotel_inventory.save_location", {
                location_name: f.loc_name,
                location_code: f.loc_code,
                parent_location: f.loc_parent || null,
                location_type: f.loc_type || "Store",
                department: f.loc_dept || null,
              }),
            )
          }
        >
          <F label={t("Location name")}>
            <Input density="sm" fluid required value={f.loc_name ?? ""} onChange={set("loc_name")} />
          </F>
          <F label={t("Location code")}>
            <Input density="sm" fluid required value={f.loc_code ?? ""} onChange={set("loc_code")} />
          </F>
          <F label={t("Type")}>
            <Select density="sm" fluid value={f.loc_type ?? "Store"} onChange={set("loc_type")}>
              {["Store", "Department", "Floor Store"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </Select>
          </F>
          <LocSelect locations={ctx.locations} value={f.loc_parent ?? ""} onChange={set("loc_parent")} label={t("Parent location")} includeSystem={false} />
          <F label={t("Department")}>
            <Input density="sm" fluid value={f.loc_dept ?? ""} onChange={set("loc_dept")} />
          </F>
        </Form>
      )}
    </div>
  )
}
