import type { MemoryCategory, MemoryEntry, MemoryState } from '../types/nexus';

const LOCAL_STORAGE_KEY = 'nexus_memory_state_v1';
const MAX_MEMORY_ENTRIES = 50;

type CoreMemoryRow = {
  id: string;
  kind: 'profile' | 'fact' | 'preference' | 'episode' | 'procedure';
  title: string;
  content: string;
  source?: string;
  confidence?: number;
  created_at?: string;
  updated_at?: string;
};

const categoryToKind: Record<MemoryCategory, CoreMemoryRow['kind']> = {
  fact: 'fact',
  user_pref: 'preference',
  visual_target: 'episode',
  instruction: 'procedure',
};

function rowToEntry(row: CoreMemoryRow): MemoryEntry {
  const category: MemoryCategory =
    row.kind === 'preference' || row.kind === 'profile' ? 'user_pref' :
    row.kind === 'episode' ? 'visual_target' :
    row.kind === 'procedure' ? 'instruction' : 'fact';
  return {
    id: row.id,
    category,
    key: row.title,
    value: row.content,
    confidence: Number(row.confidence ?? 1),
    timestamp: row.updated_at ? new Date(row.updated_at).getTime() : Date.now(),
    source: row.source === 'user_speech' || row.source === 'ai_inference' ? row.source : 'manual',
  };
}

function containsCredentialLikeData(value: string): boolean {
  return /private key|seed phrase|mnemonic|password|парол|сид[- ]?фраз|приватн(ый|ого) ключ/i.test(value);
}

export class MemoryEngine {
  private state: MemoryState = {
    userName: 'Оператор',
    userRole: 'Авторизованный пользователь',
    entries: [],
    autoLearnEnabled: true,
  };
  private durableConnected = false;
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
          this.state = { ...this.state, ...parsed, entries: parsed.entries.slice(0, MAX_MEMORY_ENTRIES) };
        }
      }
    } catch { /* browser storage may be unavailable */ }
  }

  private saveLocal() {
    try { localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(this.state)); } catch { /* ignore */ }
    this.notify();
  }

  private notify() {
    for (const listener of this.listeners) listener(this.getState());
  }

  subscribe(listener: (state: MemoryState) => void): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => this.listeners.delete(listener);
  }

  getState(): MemoryState {
    return { ...this.state, entries: [...this.state.entries] };
  }

  isDurableConnected(): boolean {
    return this.durableConnected;
  }

  async connect(token: string): Promise<void> {
    const response = await fetch('/api/core/session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: token.trim() }),
    });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Не удалось подключить постоянную память.');
    this.durableConnected = true;
    await this.syncWithServer();
  }

  async disconnect(): Promise<void> {
    await fetch('/api/core/session', { method: 'DELETE', credentials: 'same-origin' }).catch(() => {});
    this.durableConnected = false;
    this.notify();
  }

  async syncWithServer(): Promise<void> {
    try {
      const session = await fetch('/api/core/session', { credentials: 'same-origin' });
      this.durableConnected = session.ok && (await session.json()).authenticated === true;
      if (!this.durableConnected) return;

      const response = await fetch('/api/core/memory', { credentials: 'same-origin' });
      if (!response.ok) throw new Error('Не удалось загрузить постоянную память.');
      const data = await response.json();
      const remote = Array.isArray(data.entries) ? data.entries.map(rowToEntry) : [];

      // First connection migrates existing local notes only when the remote store is empty.
      if (remote.length === 0 && this.state.entries.length > 0) {
        for (const entry of this.state.entries) {
          if (containsCredentialLikeData(entry.key + ' ' + entry.value)) continue;
          await fetch('/api/core/memory', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              kind: categoryToKind[entry.category],
              title: entry.key,
              content: entry.value,
              source: entry.source,
              confidence: entry.confidence,
            }),
          });
        }
        const migrated = await fetch('/api/core/memory', { credentials: 'same-origin' });
        const migratedData = await migrated.json();
        this.state.entries = Array.isArray(migratedData.entries) ? migratedData.entries.map(rowToEntry).slice(0, MAX_MEMORY_ENTRIES) : [];
      } else {
        this.state.entries = remote.slice(0, MAX_MEMORY_ENTRIES);
      }
      this.saveLocal();
    } catch {
      this.durableConnected = false;
      // Keep local-only memory available during network outages.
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

  addEntry(category: MemoryCategory, key: string, value: string, source: MemoryEntry['source'] = 'manual'): MemoryEntry {
    const newEntry: MemoryEntry = {
      id: `mem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      category,
      key: key.trim().slice(0, 80),
      value: value.trim().slice(0, 500),
      confidence: 1,
      timestamp: Date.now(),
      source,
    };
    if (!newEntry.key || !newEntry.value || containsCredentialLikeData(newEntry.key + ' ' + newEntry.value)) return newEntry;

    const normKey = newEntry.key.toLowerCase();
    this.state.entries = [newEntry, ...this.state.entries.filter((e) => !(e.category === category && e.key.toLowerCase() === normKey))].slice(0, MAX_MEMORY_ENTRIES);
    this.saveLocal();

    if (this.durableConnected) {
      fetch('/api/core/memory', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: categoryToKind[category], title: newEntry.key, content: newEntry.value, source, confidence: 1 }),
      }).then(async (res) => {
        if (!res.ok) throw new Error('Memory write failed');
        const data = await res.json();
        const saved = rowToEntry(data.entry);
        this.state.entries = this.state.entries.map((entry) => entry.id === newEntry.id ? saved : entry);
        this.saveLocal();
      }).catch(() => { this.durableConnected = false; });
    }
    return newEntry;
  }

  deleteEntry(id: string) {
    this.state.entries = this.state.entries.filter((entry) => entry.id !== id);
    this.saveLocal();
    if (this.durableConnected && !id.startsWith('mem_')) {
      fetch(`/api/core/memory/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => {});
    }
  }

  clearAll() {
    this.state.entries = [];
    this.saveLocal();
    if (this.durableConnected) {
      fetch('/api/core/memory', { method: 'DELETE', credentials: 'same-origin' }).catch(() => {});
    }
  }

  evaluateForLearning(text: string): MemoryEntry | null {
    if (!this.state.autoLearnEnabled || !text || text.length < 5) return null;
    const nameMatch = text.match(/(?:меня зовут|моё имя|зови меня)\s+([А-Яа-яA-Za-z0-9_-]+)/i);
    if (nameMatch?.[1]) {
      const extractedName = nameMatch[1].trim();
      this.setUserName(extractedName);
      return this.addEntry('user_pref', 'Имя оператора', extractedName, 'user_speech');
    }
    const rememberMatch = text.match(/(?:запомни|сохрани в память|обрати внимание|зафиксируй)\s*[:,\-]?\s*(.+)/i);
    if (rememberMatch?.[1]) {
      const fact = rememberMatch[1].trim();
      if (fact.length > 2) return this.addEntry('fact', fact.length > 30 ? `${fact.slice(0, 27)}...` : fact, fact, 'user_speech');
    }
    const ownershipMatch = text.match(/(?:это мой|это моя|это моё|это наш)\s+([А-Яа-яA-Za-z0-9_\s]{3,40})/i);
    if (ownershipMatch?.[1]) {
      const target = ownershipMatch[1].trim();
      return this.addEntry('visual_target', `Пользовательский объект: ${target}`, 'Идентифицирован как собственность оператора', 'user_speech');
    }
    return null;
  }
}

export const memoryEngine = new MemoryEngine();
