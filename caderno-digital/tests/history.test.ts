import { describe, expect, it } from 'vitest';
import { History } from '../src/core/history';

describe('histórico (undo/redo)', () => {
  it('desfaz e refaz na ordem correta e limpa o redo ao empilhar', () => {
    let v = 0;
    const h = new History(10);
    const set = (from: number, to: number) => ({ label: 'x', undo: () => (v = from), redo: () => (v = to) });
    v = 1; h.push(set(0, 1));
    v = 2; h.push(set(1, 2));
    h.undo(); expect(v).toBe(1);
    h.undo(); expect(v).toBe(0);
    expect(h.canUndo).toBe(false);
    h.redo(); expect(v).toBe(1);
    v = 5; h.push(set(1, 5));
    expect(h.canRedo).toBe(false);
  });
  it('respeita o limite', () => {
    const h = new History(3);
    for (let i = 0; i < 10; i++) h.push({ label: String(i), undo() {}, redo() {} });
    let n = 0;
    while (h.undo()) n++;
    expect(n).toBe(3);
  });
});
