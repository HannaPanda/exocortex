import { createHash, randomBytes } from 'node:crypto';

const DEFAULT_TTL_MS = 300_000;

/**
 * Sorts object keys recursively so the same payload always serializes to the
 * same string, regardless of property insertion order.
 */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    return `{${entries.map(([key, val]) => `${JSON.stringify(key)}:${stableStringify(val)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function deriveKey(input: GatedCall): string {
  const material = `${input.principal ?? ''}\n${input.toolName}\n${input.target}\n${stableStringify(input.payload)}`;
  return createHash('sha256').update(material).digest('hex');
}

interface PendingEntry {
  expiresAt: number;
}

/** A question put to a person, waiting for its one answer (issue #445). */
interface OpenQuestion {
  key: string;
  expiresAt: number;
}

/** The call a confirmation is about. */
interface GatedCall {
  toolName: string;
  target: string;
  payload: unknown;
  principal?: string | undefined;
}

/**
 * Two-step confirmation for mutating tools.
 *
 * The pending key is derived server-side from the tool name, its declared
 * write target and a hash of the payload. A client cannot fabricate a
 * confirmation for an operation it did not first request, and it cannot swap
 * the payload between the announcement and the confirmation. This exists
 * because flauschibrain shipped a confirmation gate keyed on a client-supplied
 * token *twice* — that lets a model confirm an operation it never announced.
 */
export class WriteConfirmationGate {
  private readonly ttlMs: number;
  private readonly pending = new Map<string, PendingEntry>();
  private readonly questions = new Map<string, OpenQuestion>();

  constructor(options?: { ttlMs?: number }) {
    this.ttlMs = options?.ttlMs ?? DEFAULT_TTL_MS;
  }

  /**
   * Returns 'confirmed' when a matching pending entry exists (and consumes
   * it), otherwise records the entry and returns 'pending' with the German
   * prompt.
   */
  check(input: {
    toolName: string;
    target: string;
    payload: unknown;
    /**
     * Who is asking. One gate instance serves every caller of the HTTP
     * endpoint, so without this two users announcing the same write would
     * confirm each other's: the first call would arm the gate and the second
     * user's first call would fire it. Absent for stdio, where the gate lives
     * in a subprocess belonging to a single client.
     */
    principal?: string;
  }): { state: 'confirmed' } | { state: 'pending'; message: string } {
    this.prune();
    const key = deriveKey(input);
    const entry = this.pending.get(key);
    if (entry !== undefined && entry.expiresAt > Date.now()) {
      this.pending.delete(key);
      return { state: 'confirmed' };
    }
    this.pending.set(key, { expiresAt: Date.now() + this.ttlMs });
    const ttlMinutes = Math.max(1, Math.round(this.ttlMs / 60_000));
    return {
      state: 'pending',
      message:
        `${input.toolName} auf ${input.target} verändert Daten und wurde noch NICHT ausgeführt. ` +
        'Zum Bestätigen schick denselben Aufruf ein zweites Mal, Zeichen für Zeichen identisch: ' +
        'gleiches Werkzeug, gleiches Ziel, exakt dieselben Parameter. ' +
        'Jede Abweichung zählt als neuer Vorgang und verlangt wieder zwei Aufrufe, auch ein ' +
        'einzelnes geändertes Zeichen im Inhalt, anderes Escaping oder ein anderer Modus. ' +
        'Formuliere den Inhalt also nicht um und versuche nicht, ihn zu "reparieren", sondern ' +
        'wiederhole ihn unverändert. Diese Rückfrage ist kein Fehler und kein Hinweis darauf, ' +
        'dass mit deinem Inhalt etwas nicht stimmt. ' +
        `Ohne Bestätigung verfällt der Vorgang nach ${ttlMinutes} Minuten.`,
    };
  }

  /**
   * Remembers a question about one call and names it (issue #445). The name is
   * random and says nothing, so there is nothing in it to tamper with: what
   * was asked stays here.
   */
  openQuestion(call: GatedCall): string {
    this.prune();
    const name = randomBytes(32).toString('base64url');
    this.questions.set(name, { key: deriveKey(call), expiresAt: Date.now() + this.ttlMs });
    return name;
  }

  /**
   * Whether this name stands for a question about exactly this call. Used up
   * either way, so an answer counts once and a wrong one ends the question.
   */
  settleQuestion(name: string, call: GatedCall): boolean {
    this.prune();
    const question = this.questions.get(name);
    this.questions.delete(name);
    return question !== undefined && question.key === deriveKey(call);
  }

  /** Drops expired entries. Called on every use. */
  prune(now: number = Date.now()): void {
    for (const [key, entry] of this.pending.entries()) {
      if (entry.expiresAt <= now) {
        this.pending.delete(key);
      }
    }
    for (const [name, question] of this.questions.entries()) {
      if (question.expiresAt <= now) this.questions.delete(name);
    }
  }
}
