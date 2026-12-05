import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  calls: [] as Array<{ sql: string; params: unknown[] }>,
  handler: null as null | ((sql: string, params: unknown[]) => { rows: unknown[]; rowCount?: number }),
}));

vi.mock('@/lib/db', () => ({
  query: vi.fn(),
  withTransaction: async <T>(fn: (client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number }> }) => Promise<T>) =>
    fn({
      query: async (sql: string, params: unknown[] = []) => {
        db.calls.push({ sql, params });
        const out = db.handler ? db.handler(sql, params) : { rows: [], rowCount: 0 };
        return { rows: out.rows, rowCount: out.rowCount ?? out.rows.length };
      },
    }),
}));

const { handleBotAction } = await import('./repository');

describe('Telegram orphaned draft session recovery', () => {
  beforeEach(() => {
    db.calls = [];
    vi.stubEnv('TELEGRAM_PRODUCTS_ENABLED', 'true');
  });

  it('closes orphaned deleted-draft sessions and starts a fresh draft on /new', async () => {
    let createdDoc: string | null = null;
    db.handler = (sql, params) => {
      if (sql.includes('FROM telegram_product_members')) {
        return { rows: [{ id: 'member-1', telegram_id: '8638723265', locale: 'en', status: 'active' }] };
      }
      if (sql.includes('count(*)::int AS n')) {
        return { rows: [{ n: 0 }] };
      }
      if (sql.includes('FROM telegram_product_updates WHERE')) {
        return { rows: [] };
      }
      if (sql.includes('UPDATE telegram_product_sessions s') && sql.includes("SET status = 'cancelled'")) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('JOIN smartphone_editor_drafts d') && sql.includes('ORDER BY')) {
        return { rows: [] };
      }
      if (sql.includes('JOIN smartphone_editor_drafts d') && sql.includes('SELECT s.id,s.state')) {
        return { rows: [] };
      }
      if (sql.startsWith('INSERT INTO smartphone_editor_drafts')) {
        createdDoc = String(params[0]);
        return { rows: [{ id: 'draft-new' }] };
      }
      if (sql.startsWith('INSERT INTO telegram_product_sessions')) {
        return { rows: [{ id: 'session-new' }] };
      }
      if (sql.includes('FROM telegram_product_sessions s JOIN smartphone_editor_drafts d')) {
        return {
          rows: [{
            id: 'session-new',
            member_id: 'member-1',
            draft_id: 'draft-new',
            status: 'collecting',
            revision: 1,
            draft_revision: 1,
            state: { locale: 'en', stage: 'category', guided: true, condition: 'new', page: 0, warnings: [] },
            document: JSON.parse(createdDoc ?? '{}'),
          }],
        };
      }
      return { rows: [] };
    };

    const view = await handleBotAction({
      action: 'new',
      telegramId: '8638723265',
      chatId: '8638723265',
      updateId: 9001,
    });

    expect(view.sessionId).toBe('session-new');
    expect(db.calls.some(c => c.sql.includes("SET status = 'cancelled'") && c.sql.includes('d.deleted_at IS NULL'))).toBe(true);
    expect(db.calls.some(c => c.sql.startsWith('INSERT INTO smartphone_editor_drafts'))).toBe(true);
  });
});
