/**
 * E1-02：/battle 入口分流纯函数（不 import CSS / DOM，便于 node --test 直接单测）。
 *
 * 背景：/battle 不是 /train 的 WebSocket 联机引擎，而是「?c=XXXXXX」课堂 10 题引擎。
 * 历史上裸 /battle（无 query）会进自由局并串行拉取 12 个分类题库，慢网无限 spinner；
 * /j/<code> 由 _redirects 302 到 /train?room=<code>（协议不同，绝不全局 301 到 /train）。
 * 因此这里只放行合法课堂码 ?c=（4–8 位字母数字），其余一律给出原生深色空态与大厅出口。
 */

export type BattleEntryDecision =
  | { mode: 'classroom'; classroomCode: string }
  | { mode: 'empty-room-param'; roomParam: string }
  | { mode: 'empty-missing' };

export const CLASSROOM_CODE_RE = /^[A-Z0-9]{4,8}$/;

export function normalizeClassroomCode(raw: string | null | undefined): string {
  return String(raw || '').trim().toUpperCase();
}

export function isValidClassroomCode(raw: string | null | undefined): boolean {
  return CLASSROOM_CODE_RE.test(normalizeClassroomCode(raw));
}

export function resolveBattleEntry(search: string): BattleEntryDecision {
  const p = new URLSearchParams(search || '');
  const roomRaw = String(p.get('room') || '').trim();
  const cRaw = String(p.get('c') || '').trim();

  // 旧联机短链参数 ?room= 不属于本页课堂协议（本页课堂只认 ?c=）。
  // 若同时给了合法 ?c=，以课堂码为准；否则给「房间参数无效」空态，不无限转圈。
  if (roomRaw && !cRaw) {
    return { mode: 'empty-room-param', roomParam: roomRaw };
  }

  const code = normalizeClassroomCode(cRaw);
  if (!code) return { mode: 'empty-missing' };
  if (!isValidClassroomCode(code)) {
    return { mode: 'empty-room-param', roomParam: code };
  }
  return { mode: 'classroom', classroomCode: code };
}
