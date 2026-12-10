import { ResourceScreen } from "../components/ResourceScreen"
import { PageHeader } from "../components/ui/page-header"
import * as configs from "./configs"

export type ConfigName = keyof typeof configs

/** A ResourceScreen picked by config name, so the generic list screens and
 *  their configs load with the first route that needs them, not the shell.
 *  Every configured section page follows the standard pattern: the page
 *  title + subtitle first (PageHeader), then the card with its search,
 *  filters and list. */
export default function ConfiguredScreen({ config }: { config: ConfigName }) {
  const cfg = configs[config]
  return (
    <>
      <PageHeader title={cfg.title} description={cfg.description} className="mb-4" />
      <ResourceScreen config={cfg} hideHeader />
    </>
  )
}
