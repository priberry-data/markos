import { systemFor } from '@/lib/engine/execs/roster'

// Slice 7b-1 (D92): the AI Engineer's system prompt, written by code. Since 7b-2 it is
// systemFor('ai_engineer'): the charter, then the Engineer's own rules (ENGINEER_RULES in
// lib/engine/execs/roster.ts). The runner passes it as --system-prompt.

export const ENGINEER_SYSTEM = systemFor('ai_engineer')
