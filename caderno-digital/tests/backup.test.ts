import { describe, expect, it } from 'vitest';
import { collectAssetIds, remapBackup, validateBackup, BackupError, type BackupFile } from '../src/core/backup';
import { DEFAULT_BACKGROUND, DEFAULT_COVER } from '../src/core/presets';

const sample = (): BackupFile => ({
  app: 'caderno-digital', version: 1, exportedAt: 1,
  notebook: {
    id: 'nb', title: 'Física', cover: DEFAULT_COVER, pageSize: { w: 794, h: 1123 }, defaultBackground: DEFAULT_BACKGROUND,
    sections: [{ id: 's', title: 'Geral', color: '#000', pageIds: ['p1', 'p2'] }], folderId: 'f', favorite: true,
    deletedAt: null, createdAt: 1, updatedAt: 1,
  },
  pages: [
    { id: 'p1', notebookId: 'nb', background: DEFAULT_BACKGROUND, updatedAt: 1, elements: [{ id: 'i1', type: 'image', assetId: 'a1', x: 0, y: 0, w: 10, h: 10, rotation: 0 }] },
    { id: 'p2', notebookId: 'nb', background: DEFAULT_BACKGROUND, updatedAt: 1, elements: [] },
  ],
  assets: [{ id: 'a1', mime: 'image/png', w: 1, h: 1, data: 'AAAA' }],
});

describe('backup', () => {
  it('rejeita arquivos estranhos', () => {
    expect(() => validateBackup({ foo: 1 })).toThrow(BackupError);
    expect(() => validateBackup({ app: 'caderno-digital', version: 99 })).toThrow(BackupError);
  });

  it('remapeia ids e preserva a ordem das páginas', () => {
    let n = 0;
    const { notebook, pages } = remapBackup(validateBackup(sample()), () => `id${n++}`);
    expect(notebook.id).not.toBe('nb');
    expect(notebook.folderId).toBeNull();
    expect(pages.map((p) => p.id)).toEqual(notebook.sections[0].pageIds);
    expect(pages.every((p) => p.notebookId === notebook.id)).toBe(true);
    expect(pages[0].elements[0].id).not.toBe('i1');
    expect(collectAssetIds(notebook, pages)).toEqual(new Set(['a1']));
  });
});
