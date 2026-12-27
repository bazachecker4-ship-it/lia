import type { MemoryCategory, MemoryEntry, MemoryState } from '../types/nexus';

const LOCAL_STORAGE_KEY = 'nexus_memory_state_v1';
const MAX_MEMORY_ENTRIES = 500;

export class MemoryEngine {
  private state: MemoryState = {
    userName: 'Оператор',
    userRole: 'Авторизованный пользователь',
    entries: [],
    autoLearnEnabled: true,
  };

  private listeners = new Set<(state: MemoryState) => void>();

  constructor() {
    this.loadLocal();
  }

  private loadLocal() {
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.entries)) {
          this.state = {
            ...this.state,
            ...parsed,
            entries: parsed.entries.slice(0, MAX_MEMORY_ENTRIES),
          };
        }
      }
    } catch {
      // ignore
    }
  }

  private saveLocal() {
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // ignore
    }
    this.notify();
  }

  private notify() {
    for (const listener of this.listeners) {
      listener({ ...this.state, entries: [...this.state.entries] });
    }
  }

  subscribe(listener: (state: MemoryState) => void): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  getState(): MemoryState {
    return { ...this.state, entries: [...this.state.entries] };
  }

  async syncWithServer(): Promise<void> {
    try {
      const res = await fetch('/api/memory');
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.entries)) {
          const localEntries = [...this.state.entries];
          const serverIds = new Set<string>(data.entries.map((item: MemoryEntry) => item.id));
          const merged = new Map<string, MemoryEntry>();
          for (const item of localEntries) merged.set(item.id, item);
          for (const item of data.entries) merged.set(item.id, item);
          this.state.entries = Array.from(merged.values())
            .sort((a, b) => b.timestamp - a.timestamp)
            .slice(0, MAX_MEMORY_ENTRIES);
          this.saveLocal();
          // Upload local-only entries so a first sync does not discard offline notes.
          for (const item of localEntries.filter((entry) => !serverIds.has(entry.id)).slice(0, 100)) {
            fetch('/api/memory', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(item) }).catch(() => {});
          }
        }
      }
    } catch {
      // Offline fallback: keep local entries
    }
  }

  setUserName(name: string) {
    this.state.userName = name.trim().slice(0, 60);
    this.saveLocal();
    fetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userName: this.state.userName }),
    }).catch(() => {});
  }

  addEntry(
    category: MemoryCategory,
    key: string,
    value: string,
    source: MemoryEntry['source'] = 'manual'
  ): MemoryEntry {
    const newEntry: MemoryEntry = {
      id: `mem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      category,
      key: key.trim().slice(0, 80),
      value: value.trim().slice(0, 500),
      confidence: 1.0,
      timestamp: Date.now(),
      source,
    };

    const normKey = newEntry.key.toLowerCase();
    this.state.entries = [
      newEntry,
      ...this.state.entries.filter((e) => !(e.category === category && e.key.toLowerCase() === normKey)),
    ].slice(0, MAX_MEMORY_ENTRIES);
    this.saveLocal();

    fetch('/api/memory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newEntry),
    }).catch(() => {});

    return newEntry;
  }

  deleteEntry(id: string) {
    this.state.entries = this.state.entries.filter((e) => e.id !== id);
    this.saveLocal();
    fetch(`/api/memory/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
  }

  clearAll() {
    this.state.entries = [];
    this.saveLocal();
    fetch('/api/memory', { method: 'DELETE' }).catch(() => {});
  }

  /**
   * Evaluates text/speech to automatically detect and extract memory facts.
   * Returns extracted entry if detected, or null.
   */
  evaluateForLearning(text: string): MemoryEntry | null {
    if (!this.state.autoLearnEnabled || !text || text.length < 5) return null;

    const lower = text.toLowerCase();
    // Never auto-store credentials, private keys, seed phrases, recovery codes or payment secrets.
    if (/(?:private\s*key|seed\s*phrase|mnemonic|recovery\s*phrase|парол[ья]|приватн\w*\s+ключ|сид[- ]?фраз|секретн\w*\s+ключ|api[-_ ]?key|токен доступа)/i.test(text)) return null;

    // Pattern 1: User name declaration
    const nameMatch = text.match(/(?:меня зовут|моё имя|зови меня)\s+([А-Яа-яA-Za-z0-9_-]+)/i);
    if (nameMatch && nameMatch[1]) {
      const extractedName = nameMatch[1].trim();
      this.setUserName(extractedName);
      return this.addEntry('user_pref', 'Имя оператора', extractedName, 'user_speech');
    }

    // Pattern 2: Explicit "запомни:" or "сохрани:"
    const rememberMatch = text.match(/(?:запомни|сохрани в память|обрати внимание|зафиксируй)\s*[:,\-]?\s*(.+)/i);
    if (rememberMatch && rememberMatch[1]) {
      const fact = rememberMatch[1].trim();
      if (fact.length > 2) {
        const key = fact.length > 30 ? `${fact.slice(0, 27)}...` : fact;
        return this.addEntry('fact', key, fact, 'user_speech');
      }
    }

    // Pattern 3: Visual ownership ("это мой ноутбук", "это мой стол")
    const ownershipMatch = text.match(/(?:это мой|это моя|это моё|это наш)\s+([А-Яа-яA-Za-z0-9_\s]{3,40})/i);
    if (ownershipMatch && ownershipMatch[1]) {
      const target = ownershipMatch[1].trim();
      return this.addEntry('visual_target', `Пользовательский объект: ${target}`, `Идентифицирован как собственность оператора`, 'user_speech');
    }

    return null;
  }
}

export const memoryEngine = new MemoryEngine();
