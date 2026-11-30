import { SettingsScreen } from '@/components/settings/settings-screen'
import { settingsView } from '@/lib/ui/settings-view'
import { localZone } from '@/lib/utils/clock'

export const dynamic = 'force-dynamic'

// Settings in one place: Your AI, Night shift, Connections, Spend and caps, Away and Pause,
// Backups, Privacy, Your product, then Advanced folded away (design §9).
export default async function SettingsPage() {
  return <SettingsScreen view={await settingsView()} tz={localZone()} />
}
