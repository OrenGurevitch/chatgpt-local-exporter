import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import converter from '../core/converter.js';
import { convertJsonPathToMarkdownFiles, parseCliArgs } from '../json_to_md.mjs';

const {
  parseChatGPTUrl,
  extractSidebarProjects,
  extractProjectConversations,
  extractProjectLinksFromAnchors,
  sanitizeFilename,
  sanitizeFolderName,
  deduplicateFilename,
  createCodeFence,
  cleanCitations,
  extractLinearThread,
  convertConversationToMarkdown,
  convertDomMessagesToMarkdown,
  formatProjectContextMarkdown,
  extractConversationsFromExportData,
} = converter;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function makeNode(id, parent, children, role, content, extra = {}) {
  return {
    id,
    parent,
    children,
    message: role
      ? {
          id,
          author: { role, name: extra.authorName || null },
          create_time: extra.createTime ?? 1732000000,
          content,
          recipient: extra.recipient || 'all',
          channel: extra.channel || null,
          metadata: extra.metadata || {},
        }
      : null,
  };
}

describe('URL parsing (standard, Custom GPT, Projects with UTF-8 slugs, Share)', () => {
  it('parses standard /c/<uuid> URLs', () => {
    const parsed = parseChatGPTUrl('https://chatgpt.com/c/67a1b2c3-d4e5-4f67-89ab-cdef01234567?model=gpt-5');
    assert.equal(parsed.kind, 'conversation');
    assert.equal(parsed.conversationId, '67a1b2c3-d4e5-4f67-89ab-cdef01234567');
    assert.equal(parsed.gizmoId, null);
    assert.equal(parsed.isProject, false);
  });

  it('parses Custom GPT /g/<gizmo>/c/<uuid> URLs', () => {
    const parsed = parseChatGPTUrl('https://chatgpt.com/g/g-AbCdEf1234-code-helper/c/67a1b2c3-d4e5-4f67-89ab-cdef01234567');
    assert.equal(parsed.kind, 'conversation');
    assert.equal(parsed.gizmoId, 'g-AbCdEf1234');
    assert.equal(parsed.isProject, false);
    assert.equal(parsed.conversationId, '67a1b2c3-d4e5-4f67-89ab-cdef01234567');
  });

  it('parses ChatGPT Project chat & overview URLs with percent-encoded UTF-8 slugs', () => {
    const utf8Slug = encodeURIComponent('設計-メモ');
    const gizmoHex = 'g-p-67a1b2c3d4e58191aabbccddeeff0011';
    const chatUrl = `https://chatgpt.com/g/${gizmoHex}-${utf8Slug}/c/11111111-2222-3333-4444-555555555555`;
    const projectUrl = `https://chatgpt.com/g/${gizmoHex}-${utf8Slug}/project`;

    assert.equal(utf8Slug, '%E8%A8%AD%E8%A8%88-%E3%83%A1%E3%83%A2');

    const parsedChat = parseChatGPTUrl(chatUrl);
    assert.equal(parsedChat.kind, 'conversation');
    assert.equal(parsedChat.isProject, true);
    assert.equal(parsedChat.gizmoId, gizmoHex);
    assert.equal(parsedChat.gizmoSlugName, '設計 メモ');
    assert.equal(parsedChat.conversationId, '11111111-2222-3333-4444-555555555555');

    const parsedProject = parseChatGPTUrl(projectUrl);
    assert.equal(parsedProject.kind, 'project');
    assert.equal(parsedProject.isProject, true);
    assert.equal(parsedProject.gizmoId, gizmoHex);
    assert.equal(parsedProject.gizmoSlugName, '設計 メモ');
    assert.equal(parsedProject.conversationId, null);
  });

  it('parses /share/ and rejects non-ChatGPT or path-traversal URLs', () => {
    const shared = parseChatGPTUrl('https://chatgpt.com/share/e/67a1b2c3-d4e5-4f67-89ab-cdef01234567');
    assert.equal(shared.kind, 'share');
    assert.equal(shared.conversationId, '67a1b2c3-d4e5-4f67-89ab-cdef01234567');

    assert.equal(parseChatGPTUrl('https://evil.example/c/67a1b2c3-d4e5-4f67-89ab-cdef01234567').kind, 'unknown');
    assert.equal(parseChatGPTUrl('http://chatgpt.com/c/67a1b2c3-d4e5-4f67-89ab-cdef01234567').kind, 'unknown');
    assert.equal(parseChatGPTUrl('https://chatgpt.com/c/../../etc/passwd').kind, 'unknown');
  });
});

describe('Project list extraction & _PROJECT_CONTEXT.md formatting', () => {
  it('unwraps sidebar Projects defensively and extracts Project conversations with cursor', () => {
    const sidebarPayload = {
      items: [
        {
          gizmo: {
            gizmo: {
              id: 'g-p-67a1b2c3d4e58191aabbccddeeff0011',
              display: { name: '設計メモ' },
            },
          },
          conversations: {
            items: [
              { id: 'aaaa1111-bbbb-cccc-dddd-eeee00000001', title: 'Architecture Notes', create_time: 1732000000 },
            ],
          },
        },
      ],
      cursor: 'next-page-token',
    };

    const sidebar = extractSidebarProjects(sidebarPayload);
    assert.equal(sidebar.projects.length, 1);
    assert.equal(sidebar.projects[0].title, '設計メモ');
    assert.equal(sidebar.projects[0].isProject, true);
    assert.equal(sidebar.projects[0].previewChats.length, 1);
    assert.equal(sidebar.nextCursor, 'next-page-token');

    const projChats = extractProjectConversations(
      {
        items: [
          { id: 'aaaa1111-bbbb-cccc-dddd-eeee00000001', title: 'Architecture Notes' },
          { id: 'aaaa1111-bbbb-cccc-dddd-eeee00000002', title: 'Architecture Notes' },
          { id: 'aaaa1111-bbbb-cccc-dddd-eeee00000001', title: 'Duplicate entry' },
        ],
        cursor: null,
      },
      { gizmoId: 'g-p-67a1b2c3d4e58191aabbccddeeff0011' }
    );
    assert.equal(projChats.items.length, 2);
    assert.equal(projChats.nextCursor, null);
  });

  it('extracts Project chat links from DOM anchors as fallback', () => {
    const gizmoId = 'g-p-67a1b2c3d4e58191aabbccddeeff0011';
    const utf8Slug = encodeURIComponent('設計-メモ');
    const anchors = [
      { href: `/g/${gizmoId}-${utf8Slug}/c/aaaa1111-bbbb-cccc-dddd-eeee00000001`, text: '  Café Übersicht  ' },
      { href: `/g/${gizmoId}-${utf8Slug}/c/aaaa1111-bbbb-cccc-dddd-eeee00000002`, text: 'Alpha Αλφα 日本語' },
      { href: '/g/g-p-99999999999999999999999999999999/c/ffff0000-0000-0000-0000-000000000001', text: 'Other Project' },
      { href: '/c/cccc0000-0000-0000-0000-000000000001', text: 'Unrelated Root Chat' },
    ];

    const matched = extractProjectLinksFromAnchors(anchors, gizmoId, 'https://chatgpt.com');
    assert.equal(matched.length, 2);
    assert.equal(matched[0].title, 'Café Übersicht');
    assert.equal(matched[1].title, 'Alpha Αλφα 日本語');
  });

  it('formats _PROJECT_CONTEXT.md with instructions, uploaded files, and security note', () => {
    const ctx = formatProjectContextMarkdown(
      {
        gizmo: {
          id: 'g-p-67a1b2c3d4e58191aabbccddeeff0011',
          display: { name: '設計メモ', description: 'Sample project workspace' },
          instructions: 'Always respond with structured action items and timelines.',
        },
        files: [
          { file_id: 'file-abc123', name: 'project_spec.pdf', mime_type: 'application/pdf', size: 245760 },
        ],
      },
      {
        exportedChats: [
          { id: '11111111-2222-3333-4444-555555555555', title: 'Architecture Notes', filename: '2026-11-15__Architecture-Notes__55555555.md' },
        ],
      }
    );

    assert.equal(ctx.title, '設計メモ');
    assert.match(ctx.markdown, /# Project Context: 設計メモ/);
    assert.match(ctx.markdown, /Always respond with structured action items/);
    assert.match(ctx.markdown, /`project_spec\.pdf`/);
    assert.match(ctx.markdown, /intentionally does not download presigned files/);
    assert.match(ctx.markdown, /2026-11-15__Architecture-Notes__55555555\.md/);
  });

  it('formats clean _PROJECT_CONTEXT.md when Project instructions are empty and 0 files are attached', () => {
    const ctx = formatProjectContextMarkdown(
      {
        gizmo: {
          id: 'g-p-67a1b2c3d4e58191aabbccddeeff0011',
          display: { name: 'Minimal Project' },
          instructions: '',
        },
        files: [],
      },
      {
        exportedChats: [
          { id: '11111111-2222-3333-4444-555555555555', title: 'First Chat', filename: '2026-11-15__First-Chat__55555555.md' },
        ],
      }
    );

    assert.equal(ctx.title, 'Minimal Project');
    assert.equal(ctx.instructions, '');
    assert.equal(ctx.files.length, 0);
    assert.match(ctx.markdown, /attached_file_count: 0/);
    assert.match(ctx.markdown, /chat_count: 1/);
    assert.match(ctx.markdown, /No custom project instructions found/);
    assert.match(ctx.markdown, /No uploaded project files reported/);
    assert.match(ctx.markdown, /2026-11-15__First-Chat__55555555\.md/);
  });
});

describe('Multilingual Unicode, duplicate titles, and Windows/macOS filename safety', () => {
  it('preserves European accents, Japanese, Korean, Greek, and mixed Unicode titles cleanly', () => {
    const f1 = sanitizeFilename('Café Übersicht', '67a1b2c3-d4e5-4f67-89ab-11111111aaaa', 1731628800);
    const f2 = sanitizeFilename('設計ドキュメント', '67a1b2c3-d4e5-4f67-89ab-22222222bbbb', 1731628800);
    const f3 = sanitizeFilename('프로젝트 회의록', '67a1b2c3-d4e5-4f67-89ab-33333333cccc', 1731628800);
    const f4 = sanitizeFilename('Alpha Αλφα 日本語', '67a1b2c3-d4e5-4f67-89ab-44444444dddd', 1731628800);

    assert.equal(f1, '2024-11-15__Café-Übersicht__1111aaaa');
    assert.equal(f2, '2024-11-15__設計ドキュメント__2222bbbb');
    assert.equal(f3, '2024-11-15__프로젝트-회의록__3333cccc');
    assert.equal(f4, '2024-11-15__Alpha-Αλφα-日本語__4444dddd');
  });

  it('prevents collisions across 4 duplicate titles + case-insensitive dedup', () => {
    const ids = [
      '67a1b2c3-d4e5-4f67-89ab-00000001a1b2',
      '67a1b2c3-d4e5-4f67-89ab-00000002c3d4',
      '67a1b2c3-d4e5-4f67-89ab-00000003e5f6',
      '67a1b2c3-d4e5-4f67-89ab-00000004a7b8',
    ];
    const used = new Set();
    const names = ids.map((id) => deduplicateFilename(sanitizeFilename('Architecture Notes', id, 1731628800), used));
    assert.equal(new Set(names).size, 4);

    // Even identical base names (or case variants on Windows/macOS) deduplicate cleanly
    const usedCase = new Set();
    assert.equal(deduplicateFilename('2026-11-15__Duplicate-Chat-Example__aabbccdd', usedCase), '2026-11-15__Duplicate-Chat-Example__aabbccdd');
    assert.equal(deduplicateFilename('2026-11-15__duplicate-chat-example__aabbccdd', usedCase), '2026-11-15__duplicate-chat-example__aabbccdd__2');
  });

  it('neutralizes path traversal, BiDi spoofing, illegal chars, Windows reserved names, and long UTF-8 stems', () => {
    const evil1 = sanitizeFilename('../../etc/passwd', '12345678', 1731628800);
    assert.ok(!evil1.includes('..'));
    assert.ok(!evil1.includes('/'));
    assert.ok(!evil1.includes('\\'));

    const evil2 = sanitizeFilename('..\\..\\Windows\\System32\u0000\u202Etxt.exe', '12345678', 1731628800);
    assert.ok(!evil2.includes('..'));
    assert.ok(!evil2.includes('\u0000'));
    assert.ok(!evil2.includes('\u202E'));

    for (const reserved of ['CON', 'prn', 'AUX', 'NUL', 'COM1', 'LPT9', 'con.txt']) {
      const folder = sanitizeFolderName(reserved);
      assert.ok(!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(folder), `Reserved name leaked: ${folder}`);
    }

    const hugeMultibyte = '設計ドキュメント概要 '.repeat(25);
    const bounded = sanitizeFilename(hugeMultibyte, 'abcdef1234567890', 1731628800);
    assert.ok([...bounded].length <= 72, `Filename stem too long: ${[...bounded].length}`);
    assert.ok(Buffer.byteLength(bounded, 'utf8') <= 120);
  });
});

describe('Iterative traversal, 2,500-node stress test, cycles, branches, and flat messages', () => {
  it('handles a 2,500-node deep linear chain with zero stack overflow', () => {
    const mapping = {};
    const count = 2500;
    for (let i = 0; i < count; i++) {
      const id = `node-${i}`;
      const parent = i === 0 ? null : `node-${i - 1}`;
      const children = i === count - 1 ? [] : [`node-${i + 1}`];
      const role = i === 0 ? 'system' : i % 2 === 1 ? 'user' : 'assistant';
      const content =
        role === 'system'
          ? { content_type: 'text', parts: [''] }
          : { content_type: 'text', parts: [`Message #${i}`] };
      mapping[id] = makeNode(id, parent, children, role, content, { createTime: 1732000000 + i });
    }

    const conv = {
      conversation_id: 'deep-chain-12345678',
      title: 'Max Length Stress Test',
      create_time: 1732000000,
      update_time: 1732002500,
      current_node: `node-${count - 1}`,
      mapping,
    };

    const thread = extractLinearThread(conv);
    assert.equal(thread.length, count);
    assert.equal(thread[0].id, 'node-0');
    assert.equal(thread[count - 1].id, `node-${count - 1}`);

    const out = convertConversationToMarkdown(conv);
    assert.equal(out.stats.turnCount, 1250);
    assert.match(out.markdown, /Message #1/);
    assert.match(out.markdown, /Message #2499/);
  });

  it('guards against cyclic parent pointers without hanging', () => {
    const mapping = {
      a: makeNode('a', 'b', ['b'], 'user', { content_type: 'text', parts: ['Hello'] }),
      b: makeNode('b', 'a', ['a'], 'assistant', { content_type: 'text', parts: ['Hi'] }),
    };
    const thread = extractLinearThread({ current_node: 'b', mapping });
    assert.equal(thread.length, 2);
  });

  it('extracts active branch and preserves alternate edited/regenerated branches when enabled', () => {
    const mapping = {
      root: makeNode('root', null, ['u1'], null, null),
      u1: makeNode('u1', 'root', ['a1_old', 'a1_new'], 'user', { content_type: 'text', parts: ['Draft a plan'] }),
      a1_old: makeNode('a1_old', 'u1', [], 'assistant', { content_type: 'text', parts: ['Old rejected answer'] }),
      a1_new: makeNode('a1_new', 'u1', [], 'assistant', { content_type: 'text', parts: ['Final accepted answer'] }),
    };
    const conv = {
      conversation_id: 'branch-test-12345678',
      title: 'Branched Chat',
      current_node: 'a1_new',
      mapping,
    };

    const activeOnly = convertConversationToMarkdown(conv, { includeAlternateBranches: false });
    assert.equal(activeOnly.stats.alternateBranches, 1);
    assert.match(activeOnly.markdown, /Final accepted answer/);
    assert.ok(!activeOnly.markdown.includes('Old rejected answer'));

    const withBranches = convertConversationToMarkdown(conv, { includeAlternateBranches: true });
    assert.match(withBranches.markdown, /Alternate Branches/);
    assert.match(withBranches.markdown, /Old rejected answer/);
  });

  it('supports newer flat messages array payload shape without mapping', () => {
    const conv = {
      id: 'flat-conv-12345678',
      title: 'Flat Format Chat',
      create_time: 1732000000,
      messages: [
        { id: 'm1', author: { role: 'user' }, content: { content_type: 'text', parts: ['Hi flat format'] } },
        { id: 'm2', author: { role: 'assistant' }, content: { content_type: 'text', parts: ['Hello back!'] } },
      ],
    };
    const out = convertConversationToMarkdown(conv);
    assert.equal(out.stats.turnCount, 1);
    assert.match(out.markdown, /Hi flat format/);
    assert.match(out.markdown, /Hello back!/);
  });
});

describe('Rich content types, code fences, LaTeX, thoughts, Canvas, Deep Research & citations', () => {
  it('uses 4+ backtick fences when code contains triple backticks', () => {
    const inner = 'Here is a markdown snippet:\n```js\nconsole.log(1);\n```\nDone.';
    const fenced = createCodeFence(inner, 'markdown');
    assert.ok(fenced.startsWith('````markdown\n'));
    assert.ok(fenced.endsWith('\n````'));
  });

  it('cleans modern PUA citations, entities, URLs, classic brackets, and leaked cite tokens', () => {
    const text =
      'According to \ue200entity\ue202["organization","OpenAI",0]\ue201, the spec' +
      '\ue200cite\ue202turn0search0\ue201 states this clearly【12†source】 and links to ' +
      '\ue200url\ue202Docs\ue202https://example.com/docs\ue201.\u{E0000}\u{E0001} citeturn0search1turn0view2';

    const metadata = {
      content_references: [
        {
          matched_text: '\ue200cite\ue202turn0search0\ue201',
          items: [{ title: 'OpenAI Spec', url: 'https://example.com/spec' }],
        },
      ],
    };

    const cleaned = cleanCitations(text, metadata);
    assert.ok(cleaned.includes('OpenAI'));
    assert.ok(cleaned.includes('[OpenAI Spec](https://example.com/spec)'));
    assert.ok(cleaned.includes('[Docs](https://example.com/docs)'));
    assert.ok(!/[\ue200-\ue20f]/.test(cleaned));
    assert.ok(!/【/.test(cleaned));
    assert.ok(!cleaned.includes('citeturn0search1'));
    assert.ok(!/\u{E0000}/u.test(cleaned));
  });

  it('preserves Code Interpreter sandbox:/mnt/data/... file links in Markdown text and content_references', () => {
    const mapping = {
      u1: makeNode('u1', null, ['a1'], 'user', { content_type: 'text', parts: ['Export summary CSV'] }),
      a1: makeNode(
        'a1',
        'u1',
        [],
        'assistant',
        {
          content_type: 'text',
          parts: [
            'Generated files: [Download report.csv](sandbox:/mnt/data/report.csv) and chart\ue200filecite\ue202turn0file0\ue201.',
          ],
        },
        {
          metadata: {
            content_references: [
              {
                matched_text: '\ue200filecite\ue202turn0file0\ue201',
                title: 'chart.png',
                url: 'sandbox:/mnt/data/chart.png',
              },
            ],
          },
        }
      ),
    };

    const out = convertConversationToMarkdown({
      conversation_id: 'sandbox-link-12345678',
      title: 'Code Interpreter Output',
      create_time: 1732000000,
      current_node: 'a1',
      mapping,
    });

    assert.ok(out.markdown.includes('[Download report.csv](sandbox:/mnt/data/report.csv)'));
    assert.ok(out.markdown.includes('[chart.png](sandbox:/mnt/data/chart.png)'));
    assert.ok(!/[\ue200-\ue20f]/.test(out.markdown));
  });

  it('preserves LaTeX, multimodal attachments, thoughts, tool output, Canvas, and Deep Research', () => {
    const mapping = {
      r: makeNode('r', null, ['sys'], null, null),
      sys: makeNode('sys', 'r', ['u1'], 'system', { content_type: 'user_editable_context', parts: ['Hidden profile'] }),
      u1: makeNode(
        'u1',
        'sys',
        ['t1'],
        'user',
        {
          content_type: 'multimodal_text',
          parts: [
            'Check \\(\\int_0^\\infty e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}\\) and this chart:',
            { content_type: 'image_asset_pointer', asset_pointer: 'sediment://file_abc', width: 800, height: 600, size_bytes: 51200 },
          ],
        },
        {
          metadata: {
            attachments: [{ id: 'f1', name: 'budget.xlsx', mimeType: 'application/vnd.ms-excel', size: 10240 }],
          },
        }
      ),
      t1: makeNode('t1', 'u1', ['recap'], 'assistant', {
        content_type: 'thoughts',
        thoughts: [{ summary: 'Evaluating integral', content: 'Standard Gaussian integral.' }],
      }),
      recap: makeNode('recap', 't1', ['code1'], 'assistant', { content_type: 'reasoning_recap', content: '' }, {
        metadata: { finished_duration_sec: 12 },
      }),
      code1: makeNode('code1', 'recap', ['out1'], 'assistant', {
        content_type: 'code',
        language: 'python',
        text: 'print("```nested```")',
      }, { recipient: 'python' }),
      out1: makeNode('out1', 'code1', ['canvas1'], 'tool', {
        content_type: 'execution_output',
        text: '```nested```',
      }, {
        authorName: 'python',
        metadata: { aggregate_result: { messages: [{ message_type: 'image', image_url: 'file-service://chart1' }] } },
      }),
      canvas1: makeNode('canvas1', 'out1', ['dr1'], 'assistant', {
        content_type: 'code',
        text: JSON.stringify({ name: 'plan.py', type: 'code/python', content: 'def solve():\n    return 42' }),
      }, { recipient: 'canmore.create_textdoc' }),
      dr1: makeNode('dr1', 'canvas1', ['ans1'], 'assistant', { content_type: 'text', parts: [''] }, {
        metadata: {
          chatgpt_sdk: {
            widget_state: { report_message: { content: { parts: ['# Market Brief\n\nKey insight here.'] } } },
          },
        },
      }),
      ans1: makeNode('ans1', 'dr1', [], 'assistant', {
        content_type: 'text',
        parts: ['Final answer with $$E = mc^2$$!'],
      }, { metadata: { model_slug: 'gpt-5-thinking' } }),
    };

    const conv = {
      conversation_id: 'rich-test-87654321',
      title: 'Rich Content: "Quotes" & Math',
      create_time: 1732000000,
      update_time: 1732000500,
      current_node: 'ans1',
      mapping,
    };

    const full = convertConversationToMarkdown(conv, { includeThoughts: true, includeToolOutputs: true });
    assert.ok(!full.markdown.includes('Hidden profile'));
    assert.ok(full.markdown.includes('\\(\\int_0^\\infty e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}\\)'));
    assert.ok(full.markdown.includes('$$E = mc^2$$'));
    assert.ok(full.markdown.includes('`budget.xlsx`'));
    assert.ok(full.markdown.includes('800x600'));
    assert.ok(full.markdown.includes('Evaluating integral'));
    assert.ok(full.markdown.includes('Thought for 12s'));
    assert.ok(full.markdown.includes('````python'));
    assert.ok(full.markdown.includes('file-service://chart1'));
    assert.ok(full.markdown.includes('### Canvas: plan.py'));
    assert.ok(full.markdown.includes('### Deep Research Report'));
    assert.ok(full.markdown.includes('model: "gpt-5-thinking"'));

    const lean = convertConversationToMarkdown(conv, { includeThoughts: false, includeToolOutputs: false });
    assert.ok(!lean.markdown.includes('Evaluating integral'));
    assert.ok(!lean.markdown.includes('Execution Output'));
    assert.ok(lean.markdown.includes('### Canvas: plan.py'));
    assert.ok(lean.markdown.includes('### Deep Research Report'));
  });

  it('stamps explicit DOM fallback warning banner', () => {
    const res = convertDomMessagesToMarkdown({
      title: 'Fallback Chat',
      conversationId: '11112222-3333-4444-5555-666677778888',
      url: 'https://chatgpt.com/c/11112222-3333-4444-5555-666677778888',
      messages: [
        { role: 'user', text: 'Question?' },
        { role: 'assistant', text: 'Answer.' },
      ],
    });
    assert.match(res.markdown, /\[WARNING: DOM FALLBACK - MAY BE INCOMPLETE\]/);
    assert.match(res.markdown, /source: "dom-fallback"/);
  });
});

describe('OpenAI official conversations.json array & json_to_md.mjs CLI', () => {
  it('converts official conversations.json array with duplicate CJK titles and skips metadata JSON', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatgpt-exp-test-'));
    try {
      const officialArray = [
        {
          conversation_id: '11111111-1111-1111-1111-aaaaaaaa1111',
          title: '設計ドキュメント',
          create_time: 1731628800,
          current_node: 'a1',
          mapping: {
            u1: makeNode('u1', null, ['a1'], 'user', { content_type: 'text', parts: ['First chat'] }),
            a1: makeNode('a1', 'u1', [], 'assistant', { content_type: 'text', parts: ['First reply'] }),
          },
        },
        {
          conversation_id: '22222222-2222-2222-2222-bbbbbbbb2222',
          title: '設計ドキュメント',
          create_time: 1731628800,
          current_node: 'a2',
          mapping: {
            u2: makeNode('u2', null, ['a2'], 'user', { content_type: 'text', parts: ['Second chat'] }),
            a2: makeNode('a2', 'u2', [], 'assistant', { content_type: 'text', parts: ['Second reply'] }),
          },
        },
      ];

      assert.equal(extractConversationsFromExportData(officialArray).length, 2);

      const inDir = path.join(tmpDir, 'raw-json');
      const outDir = path.join(tmpDir, 'md-out');
      fs.mkdirSync(inDir, { recursive: true });
      fs.writeFileSync(path.join(inDir, 'conversations.json'), JSON.stringify(officialArray), 'utf8');
      fs.writeFileSync(path.join(inDir, '_PROJECT_METADATA.json'), JSON.stringify({ gizmo: { id: 'g-p-123' } }), 'utf8');

      const parsedArgs = parseCliArgs([inDir, '--out', outDir, '--no-thoughts']);
      assert.equal(parsedArgs.options.includeThoughts, false);

      const res = convertJsonPathToMarkdownFiles(inDir, { outDir });
      assert.equal(res.written.length, 2);
      assert.equal(res.skipped.length, 1);
      const mdFiles = fs.readdirSync(outDir).filter((f) => f.endsWith('.md'));
      assert.equal(mdFiles.length, 2);
      assert.ok(mdFiles.every((f) => f.includes('設計ドキュメント')));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Security invariants, MV3 manifest validation & console-export.js sandbox', () => {
  it('verifies chrome-extension/lib/converter.js and console-export.js mirror core/converter.js', () => {
    const coreSrc = fs.readFileSync(path.join(REPO_ROOT, 'core/converter.js'), 'utf8');
    const extCoreSrc = fs.readFileSync(path.join(REPO_ROOT, 'chrome-extension/lib/converter.js'), 'utf8');
    const consoleSrc = fs.readFileSync(path.join(REPO_ROOT, 'console-export.js'), 'utf8');

    assert.equal(extCoreSrc, coreSrc, 'chrome-extension/lib/converter.js must match core/converter.js byte-for-byte');
    assert.ok(consoleSrc.includes(coreSrc.trimEnd()), 'console-export.js must embed verbatim core/converter.js');
  });

  it('verifies manifest.json is valid MV3 with minimal permissions, strict CSP, and existing files', () => {
    const extDir = path.join(REPO_ROOT, 'chrome-extension');
    const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));

    assert.equal(manifest.manifest_version, 3);
    assert.deepEqual(manifest.host_permissions, ['https://chatgpt.com/*']);
    assert.deepEqual(manifest.permissions.slice().sort(), ['downloads', 'scripting', 'tabs']);
    assert.match(manifest.content_security_policy.extension_pages, /connect-src 'none'/);
    assert.ok(fs.existsSync(path.join(extDir, manifest.action.default_popup)));
    for (const iconPath of Object.values(manifest.icons)) {
      assert.ok(fs.existsSync(path.join(extDir, iconPath)), `Missing icon: ${iconPath}`);
    }
  });

  it('verifies zero external URLs and zero dangerous sinks across all runtime files', () => {
    const runtimeFiles = [
      'core/converter.js',
      'json_to_md.mjs',
      'console-export.js',
      'chrome-extension/manifest.json',
      'chrome-extension/popup.html',
      'chrome-extension/popup.js',
      'chrome-extension/lib/converter.js',
      'chrome-extension/lib/page-agent.js',
    ];

    const forbiddenSinks = [/\beval\s*\(/, /\bnew\s+Function\b/, /\.innerHTML\b/, /\.outerHTML\b/, /\bdocument\.write\b/, /\bXMLHttpRequest\b/, /\bWebSocket\b/, /\bsendBeacon\b/];
    const urlRe = /https?:\/\/[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+/g;
    const allowedDomains = new Set(['https://chatgpt.com']);

    for (const rel of runtimeFiles) {
      const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      for (const re of forbiddenSinks) {
        assert.ok(!re.test(content), `Forbidden sink ${re} found in ${rel}`);
      }
      const urls = content.match(urlRe) || [];
      for (const u of urls) {
        assert.ok(allowedDomains.has(u.toLowerCase()), `Disallowed external URL "${u}" found in ${rel}`);
      }
    }
  });

  it('runs console-export.js in a simulated chatgpt.com sandbox and exports a Project end-to-end', async () => {
    const consoleSrc = fs.readFileSync(path.join(REPO_ROOT, 'console-export.js'), 'utf8');
    const gizmoId = 'g-p-67a1b2c3d4e58191aabbccddeeff0011';
    const convId = 'aaaa1111-bbbb-cccc-dddd-eeee00000001';
    const writtenFiles = new Map();
    const fetchedPaths = [];

    function makeMockDir(prefix) {
      return {
        name: prefix || 'root',
        async getDirectoryHandle(name) {
          return makeMockDir(prefix ? `${prefix}/${name}` : name);
        },
        async getFileHandle(name) {
          const full = prefix ? `${prefix}/${name}` : name;
          return {
            async createWritable() {
              let buf = '';
              return {
                async write(chunk) { buf += String(chunk); },
                async close() { writtenFiles.set(full, buf); },
              };
            },
          };
        },
      };
    }

    const sandboxWindow = {
      async showDirectoryPicker() {
        return makeMockDir('PickedRoot');
      },
    };

    const sandbox = {
      window: sandboxWindow,
      location: {
        hostname: 'chatgpt.com',
        origin: 'https://chatgpt.com',
        href: `https://chatgpt.com/g/${gizmoId}-${encodeURIComponent('設計-メモ')}/project`,
      },
      document: {
        cookie: 'oai-did=device-123; _account=default',
        title: '設計メモ - ChatGPT',
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
      },
      console: { log: () => {}, warn: () => {}, error: () => {}, table: () => {} },
      setTimeout,
      clearTimeout,
      URL,
      Blob,
      async fetch(url, init) {
        fetchedPaths.push({ url, headers: init && init.headers });
        if (url === '/api/auth/session') {
          return { ok: true, status: 200, json: async () => ({ accessToken: 'eyJhbGciOiMockValidToken12345' }) };
        }
        if (url === `/backend-api/gizmos/${gizmoId}`) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              gizmo: { id: gizmoId, display: { name: '設計メモ' }, instructions: 'Stay concise.' },
              files: [{ file_id: 'file-1', name: 'notes.pdf', size: 4096 }],
            }),
          };
        }
        if (url.startsWith(`/backend-api/gizmos/${gizmoId}/conversations`)) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              items: [{ id: convId, title: 'Architecture Notes', create_time: 1731628800 }],
              cursor: null,
            }),
          };
        }
        if (url === `/backend-api/conversation/${convId}`) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              conversation_id: convId,
              title: 'Architecture Notes',
              create_time: 1731628800,
              current_node: 'a1',
              mapping: {
                u1: makeNode('u1', null, ['a1'], 'user', { content_type: 'text', parts: ['Hello'] }),
                a1: makeNode('a1', 'u1', [], 'assistant', { content_type: 'text', parts: ['World'] }),
              },
            }),
          };
        }
        return { ok: false, status: 404, headers: { get: () => null } };
      },
    };

    vm.runInNewContext(consoleSrc, sandbox);
    assert.equal(typeof sandboxWindow.exportCurrentProject, 'function');
    assert.equal(typeof sandboxWindow.exportCurrentChat, 'function');
    assert.equal(typeof sandboxWindow.exportChats, 'function');
    assert.equal(typeof sandboxWindow.listMyProjects, 'function');

    const projResult = await sandboxWindow.exportCurrentProject();
    assert.equal(projResult.ok, true);
    assert.equal(projResult.projectTitle, '設計メモ');

    assert.ok(fetchedPaths.length >= 4);
    for (const req of fetchedPaths) {
      assert.ok(req.url.startsWith('/api/') || req.url.startsWith('/backend-api/'));
      if (req.headers) {
        assert.equal(req.headers['ChatGPT-Account-Id'], undefined);
      }
    }

    const keys = Array.from(writtenFiles.keys());
    assert.ok(keys.some((k) => k.endsWith('/_PROJECT_CONTEXT.md')), `Missing _PROJECT_CONTEXT.md in ${keys}`);
    assert.ok(keys.some((k) => k.includes('Architecture-Notes') && k.endsWith('.md')), `Missing chat .md in ${keys}`);
    assert.ok(keys.some((k) => k.includes('/raw-json/') && k.endsWith('.json')), `Missing raw-json backup in ${keys}`);
  });
});

describe('Regression tests for edge cases', () => {
  it('applies index-based citations BEFORE stripping <escape>/:::writing wrappers and sorts matched_text longest-first', () => {
    const prefix = '<escape>Intro</escape> Fact';
    const refSpan = '\ue200cite\ue202t0\ue201';
    const mid = ' and legacy ';
    const legacySpan = '【1†source】';
    const fullText = prefix + refSpan + mid + legacySpan;

    const refStart = prefix.length;
    const refEnd = refStart + refSpan.length;
    const legStart = refEnd + mid.length;
    const legEnd = legStart + legacySpan.length;

    const cleaned = cleanCitations(fullText, {
      content_references: [
        { start_idx: refStart, end_idx: refEnd, items: [{ title: 'RefA', url: 'https://example.com/a' }] },
      ],
      citations: [
        { start_ix: legStart, end_ix: legEnd, metadata: { title: 'LegB', url: 'https://example.com/b' } },
      ],
    });

    assert.ok(cleaned.includes('Intro Fact'));
    assert.ok(!cleaned.includes('<escape>'));
    assert.ok(cleaned.includes('[RefA](https://example.com/a)'));
    assert.ok(cleaned.includes('[LegB](https://example.com/b)'));

    const overlap = cleanCitations('See [ABC] now', {
      content_references: [
        { matched_text: '[AB', alt: 'WRONG' },
        { matched_text: '[ABC]', alt: '[FullMatch](https://example.com/full)' },
      ],
    });
    assert.ok(overlap.includes('[FullMatch](https://example.com/full)'));
    assert.ok(!overlap.includes('WRONG'));
  });

  it('normalizes numeric cursors and strictly encodes [!\'()*] in page-agent.js and console-export.js', async () => {
    const sidebarNum = extractSidebarProjects({ items: [], cursor: 50 });
    assert.equal(sidebarNum.nextCursor, '50');
    const projNum = extractProjectConversations({ items: [], cursor: 100 });
    assert.equal(projNum.nextCursor, '100');

    const agentSrc = fs.readFileSync(path.join(REPO_ROOT, 'chrome-extension/lib/page-agent.js'), 'utf8');
    const fetchedUrls = [];
    const pageWindow = {};
    const agentSandbox = {
      window: pageWindow,
      location: { hostname: 'chatgpt.com', origin: 'https://chatgpt.com', href: 'https://chatgpt.com/g/g-p-67a1b2c3d4e58191aabbccddeeff0011/project' },
      document: { cookie: 'oai-did=dev-1', title: 'Test', getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
      setTimeout: (fn) => { fn(); return 0; },
      clearTimeout: () => {},
      async fetch(url) {
        fetchedUrls.push(url);
        if (url === '/api/auth/session') {
          return { ok: true, status: 200, json: async () => ({ accessToken: 'eyJvalidToken123456' }) };
        }
        if (url.includes('cursor=0&')) {
          return { ok: true, status: 200, json: async () => ({ items: [{ id: '11111111-1111-1111-1111-111111111111' }], cursor: 50 }) };
        }
        if (url.includes('cursor=50&')) {
          return { ok: true, status: 200, json: async () => ({ items: [{ id: '22222222-2222-2222-2222-222222222222' }], cursor: "tok!(a)*'b" }) };
        }
        if (url.includes('cursor=tok%21%28a%29%2A%27b&')) {
          return { ok: true, status: 200, json: async () => ({ items: [{ id: '33333333-3333-3333-3333-333333333333' }], cursor: null }) };
        }
        if (url === '/backend-api/share/aaaa1111-bbbb-cccc-dddd-eeee00000099') {
          return { ok: true, status: 200, json: async () => ({ share_id: 'aaaa1111-bbbb-cccc-dddd-eeee00000099', title: 'Shared Thread', linear_conversation: [] }) };
        }
        return { ok: false, status: 404, headers: { get: () => null } };
      },
    };
    vm.runInNewContext(agentSrc, agentSandbox);

    const listRes = await pageWindow.__chatgptLocalExporterAgent.listProjectConversations({
      gizmoId: 'g-p-67a1b2c3d4e58191aabbccddeeff0011',
    });
    assert.equal(listRes.ok, true);
    assert.equal(listRes.pages.length, 3);
    assert.ok(fetchedUrls.some((u) => u.includes('cursor=tok%21%28a%29%2A%27b&')));

    const shareRes = await pageWindow.__chatgptLocalExporterAgent.fetchConversation({
      conversationId: 'aaaa1111-bbbb-cccc-dddd-eeee00000099',
      isShare: true,
    });
    assert.equal(shareRes.ok, true);
    assert.equal(shareRes.data.title, 'Shared Thread');
  });

  it('supports exportProject({ useFolderPicker: false }), listProjects alias, and /share/ URLs in console-export.js', async () => {
    const consoleSrc = fs.readFileSync(path.join(REPO_ROOT, 'console-export.js'), 'utf8');
    const gizmoId = 'g-p-67a1b2c3d4e58191aabbccddeeff0011';
    const shareId = '67a1b2c3-d4e5-4f67-89ab-cdef01234567';
    const downloads = [];
    const fetchedUrls = [];

    class MockURL extends URL {
      static createObjectURL() { return 'blob:mock'; }
      static revokeObjectURL() {}
    }

    const sandboxWindow = {};
    const sandbox = {
      window: sandboxWindow,
      location: {
        hostname: 'chatgpt.com',
        origin: 'https://chatgpt.com',
        href: `https://chatgpt.com/g/${gizmoId}/project`,
      },
      document: {
        cookie: 'oai-did=dev-2',
        title: 'Project - ChatGPT',
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: () => ({ style: {}, click() { downloads.push(this.download); } }),
        body: { appendChild() {}, removeChild() {} },
      },
      console: { log: () => {}, warn: () => {}, error: () => {}, table: () => {} },
      setTimeout: (fn) => { fn(); return 0; },
      clearTimeout: () => {},
      URL: MockURL,
      Blob,
      async fetch(url) {
        fetchedUrls.push(url);
        if (url === '/api/auth/session') {
          return { ok: true, status: 200, json: async () => ({ accessToken: 'eyJvalidToken123456' }) };
        }
        if (url === `/backend-api/gizmos/${gizmoId}`) {
          return { ok: true, status: 200, json: async () => ({ gizmo: { id: gizmoId, display: { name: 'MyProj' } } }) };
        }
        if (url.startsWith(`/backend-api/gizmos/${gizmoId}/conversations`)) {
          return { ok: true, status: 200, json: async () => ({ items: [{ id: '11111111-2222-3333-4444-555555555555', title: 'Chat One' }], cursor: null }) };
        }
        if (url === '/backend-api/conversation/11111111-2222-3333-4444-555555555555') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              conversation_id: '11111111-2222-3333-4444-555555555555',
              title: 'Chat One',
              current_node: 'a1',
              mapping: {
                u1: makeNode('u1', null, ['a1'], 'user', { content_type: 'text', parts: ['Hi'] }),
                a1: makeNode('a1', 'u1', [], 'assistant', { content_type: 'text', parts: ['Yo'] }),
              },
            }),
          };
        }
        if (url === `/backend-api/share/${shareId}`) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              share_id: shareId,
              title: 'Shared Linear Chat',
              create_time: 1732000000,
              linear_conversation: [
                makeNode('u1', null, ['a1'], 'user', { content_type: 'text', parts: ['Shared Q'] }),
                makeNode('a1', 'u1', [], 'assistant', { content_type: 'text', parts: ['Shared A'] }),
              ],
            }),
          };
        }
        return { ok: false, status: 404, headers: { get: () => null } };
      },
    };

    vm.runInNewContext(consoleSrc, sandbox);
    assert.equal(sandboxWindow.listProjects, sandboxWindow.listMyProjects);

    const res = await sandboxWindow.exportProject({ useFolderPicker: false, includeJson: false });
    assert.equal(res.ok, true);
    assert.equal(res.projectTitle, 'MyProj');
    assert.ok(downloads.includes('_PROJECT_CONTEXT.md'));

    const shareBatch = await sandboxWindow.exportChats([`https://chatgpt.com/share/e/${shareId}`], { useFolderPicker: false, includeJson: false });
    assert.equal(shareBatch.length, 1);
    assert.equal(shareBatch[0].ok, true);
    assert.equal(shareBatch[0].title, 'Shared Linear Chat');
    assert.ok(fetchedUrls.includes(`/backend-api/share/${shareId}`));
  });

  it('verifies popup.js fixes: instant downloads.search completion, interrupted error, Project B switch, and discarded tabs', async () => {
    const popupSrc = fs.readFileSync(path.join(REPO_ROOT, 'chrome-extension/popup.js'), 'utf8');

    function createMockEl(tag) {
      return {
        tagName: tag,
        value: '',
        checked: true,
        disabled: false,
        textContent: '',
        style: {},
        children: [],
        get firstChild() { return this.children[0] || null; },
        classList: { add() {}, remove() {} },
        appendChild(child) {
          this.children.push(child);
          if (tag === 'select' && (child.selected || this.children.length === 1)) {
            this.value = child.value;
          }
          return child;
        },
        removeChild(child) {
          const idx = this.children.indexOf(child);
          if (idx >= 0) this.children.splice(idx, 1);
        },
        addEventListener(ev, fn) { this['_on_' + ev] = fn; },
      };
    }

    async function runPopupScenario({ searchQuery, tabs, agentHandler, downloadState = 'complete', downloadError = null }) {
      const elements = new Map([
        ['activeTabInfo', createMockEl('span')],
        ['openTabsCount', createMockEl('span')],
        ['projectSelect', createMockEl('select')],
        ['projectHint', createMockEl('p')],
        ['folderInput', createMockEl('input')],
        ['optJson', createMockEl('input')],
        ['optThoughts', createMockEl('input')],
        ['optTools', createMockEl('input')],
        ['optBranches', createMockEl('input')],
        ['optDomFallback', createMockEl('input')],
        ['btnOpenTab', createMockEl('button')],
        ['btnLoadProjects', createMockEl('button')],
        ['btnExportCurrent', createMockEl('button')],
        ['btnExportProject', createMockEl('button')],
        ['btnExportAllTabs', createMockEl('button')],
        ['progressSection', createMockEl('section')],
        ['progressText', createMockEl('span')],
        ['progressCounter', createMockEl('span')],
        ['progressBarFill', createMockEl('div')],
        ['logList', createMockEl('ul')],
      ]);
      elements.get('optBranches').checked = false;

      const executedCalls = [];
      const downloadCalls = [];
      const onChangedListeners = new Set();
      let nextDlId = 1;

      const sandbox = {
        ChatGPTExporterCore: converter,
        URLSearchParams,
        Blob,
        URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
        location: { search: searchQuery },
        document: {
          body: { classList: { add() {}, remove() {} } },
          getElementById: (id) => elements.get(id),
          createElement: (tag) => createMockEl(tag),
        },
        setTimeout: (fn, ms) => {
          if (ms >= 5000) return 999;
          fn();
          return 1;
        },
        clearTimeout: () => {},
        chrome: {
          runtime: { getURL: (p) => 'chrome-extension://mock/' + p },
          tabs: {
            async query(q) {
              if (q.active) return [tabs[0]];
              return tabs;
            },
            create() {},
          },
          scripting: {
            async executeScript(spec) {
              if (spec.files) return [{ result: null }];
              const [action, args] = spec.args;
              executedCalls.push({ tabId: spec.target.tabId, action, args });
              return [{ result: await agentHandler(spec.target.tabId, action, args) }];
            },
          },
          downloads: {
            onChanged: {
              addListener: (fn) => onChangedListeners.add(fn),
              removeListener: (fn) => onChangedListeners.delete(fn),
            },
            async download(opts) {
              const id = nextDlId++;
              downloadCalls.push({ id, ...opts });
              return id;
            },
            async search({ id }) {
              return [{ id, state: downloadState, error: downloadError }];
            },
          },
        },
      };
      sandbox.globalThis = sandbox;

      const startTime = Date.now();
      vm.runInNewContext(popupSrc, sandbox);
      await new Promise((r) => setTimeout(r, 80));
      return {
        elapsedMs: Date.now() - startTime,
        elements,
        executedCalls,
        downloadCalls,
      };
    }

    const projA = 'g-p-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const projB = 'g-p-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const scenA = await runPopupScenario({
      searchQuery: `?mode=tab&autostart=project&sourceTabId=1&gizmoId=${projB}&projectName=ProjectB&json=0`,
      tabs: [{ id: 1, url: `https://chatgpt.com/g/${projA}/project`, title: 'Project A - ChatGPT', discarded: false }],
      agentHandler: async (_tabId, action, args) => {
        if (action === 'fetchProjectDetails') {
          return { ok: true, data: { gizmo: { id: args.gizmoId, display: { name: 'Project B Real' } } } };
        }
        if (action === 'listProjectConversations') {
          return {
            ok: true,
            origin: 'https://chatgpt.com',
            pages: [{ items: [{ id: 'bbbb1111-2222-3333-4444-555555555555', title: 'B Chat' }], cursor: null }],
            domAnchors: [],
          };
        }
        if (action === 'fetchConversation') {
          return {
            ok: true,
            data: {
              conversation_id: args.conversationId,
              title: 'B Chat',
              current_node: 'a1',
              mapping: {
                u1: makeNode('u1', null, ['a1'], 'user', { content_type: 'text', parts: ['Q'] }),
                a1: makeNode('a1', 'u1', [], 'assistant', { content_type: 'text', parts: ['A'] }),
              },
            },
          };
        }
        return { ok: false };
      },
    });

    assert.ok(scenA.elapsedMs < 2000, `Expected fast completion via downloads.search, took ${scenA.elapsedMs}ms`);
    assert.equal(scenA.elements.get('projectSelect').value, projB);
    const detailsCall = scenA.executedCalls.find((c) => c.action === 'fetchProjectDetails');
    assert.equal(detailsCall.args.gizmoId, projB, 'Must fetch Project B, not active tab Project A');
    assert.equal(scenA.downloadCalls.length, 2);

    const scenB = await runPopupScenario({
      searchQuery: '?mode=tab&autostart=all-tabs&json=0',
      tabs: [
        { id: 10, url: 'https://chatgpt.com/c/11111111-1111-1111-1111-111111111111', title: 'Live Tab', discarded: false },
        { id: 20, url: 'https://chatgpt.com/share/22222222-2222-2222-2222-222222222222', title: 'Discarded Share Tab', discarded: true },
      ],
      agentHandler: async (tabId, action, args) => {
        assert.equal(tabId, 10, 'Must never executeScript on discarded tab 20');
        if (action === 'fetchConversation') {
          return {
            ok: true,
            data: {
              conversation_id: args.conversationId,
              title: args.isShare ? 'Shared Discarded' : 'Live Chat',
              current_node: 'a1',
              mapping: {
                u1: makeNode('u1', null, ['a1'], 'user', { content_type: 'text', parts: ['Q'] }),
                a1: makeNode('a1', 'u1', [], 'assistant', { content_type: 'text', parts: ['A'] }),
              },
            },
          };
        }
        return { ok: false };
      },
    });

    assert.equal(scenB.executedCalls.length, 2);
    assert.equal(scenB.executedCalls[1].args.isShare, true);
    assert.equal(scenB.downloadCalls.length, 2);

    const scenC = await runPopupScenario({
      searchQuery: '?mode=tab&autostart=all-tabs&json=0',
      tabs: [{ id: 10, url: 'https://chatgpt.com/c/11111111-1111-1111-1111-111111111111', title: 'Live Tab', discarded: false }],
      downloadState: 'interrupted',
      downloadError: 'USER_CANCELED',
      agentHandler: async (_tabId, action, args) => {
        if (action === 'fetchConversation') {
          return {
            ok: true,
            data: {
              conversation_id: args.conversationId,
              title: 'Interrupted Test',
              current_node: 'a1',
              mapping: {
                u1: makeNode('u1', null, ['a1'], 'user', { content_type: 'text', parts: ['Q'] }),
                a1: makeNode('a1', 'u1', [], 'assistant', { content_type: 'text', parts: ['A'] }),
              },
            },
          };
        }
        return { ok: false };
      },
    });

    const logText = JSON.stringify(scenC.elements.get('logList').children);
    assert.match(logText, /USER_CANCELED/);
    assert.match(logText, /Error/);
  });

  it('ignores Object.prototype keys ("constructor", "toString", "valueOf") in mapping graph lookups', () => {
    const conv = {
      conversation_id: 'proto-key-12345678',
      title: 'Prototype Guard Test',
      create_time: 1732000000,
      current_node: 'constructor',
      mapping: {
        u1: makeNode('u1', 'toString', ['a1', 'valueOf'], 'user', { content_type: 'text', parts: ['Hello safe'] }, { createTime: 1732000001 }),
        a1: makeNode('a1', 'u1', ['hasOwnProperty'], 'assistant', { content_type: 'text', parts: ['Safe reply'] }, { createTime: 1732000002 }),
      },
    };

    const thread = extractLinearThread(conv);
    assert.equal(thread.length, 2);
    assert.equal(thread[0].id, 'u1');
    assert.equal(thread[1].id, 'a1');

    const out = convertConversationToMarkdown(conv, { includeAlternateBranches: true });
    assert.equal(out.stats.turnCount, 1);
    assert.equal(out.stats.alternateBranches, 0);
    assert.match(out.markdown, /Hello safe/);
    assert.match(out.markdown, /Safe reply/);
  });

  it('handles 15,000 unclosed :::writing blocks and 20,000 unclosed PUA tokens in linear O(N) time', () => {
    // Valid writing block still unwraps cleanly
    const validWriting = 'Before\n:::writing{id="doc1"}\nInner paragraph\n:::\nAfter';
    assert.equal(cleanCitations(validWriting), 'Before\nInner paragraph\nAfter');

    // Adversarial unclosed inputs must stay fast (strictly O(N))
    const start = Date.now();
    const unclosedWriting = ':::writing{id="a"}\n'.repeat(15000);
    const out1 = cleanCitations(unclosedWriting);
    assert.equal(out1.length, unclosedWriting.length);

    const unclosedThenOneClose = ':::writing{id="a"}\n'.repeat(15000) + 'body\n:::';
    const out2 = cleanCitations(unclosedThenOneClose);
    assert.ok(out2.includes('body'));

    const unclosedPua = '\ue200'.repeat(20000) + 'tail';
    const out3 = cleanCitations(unclosedPua);
    assert.equal(out3, 'tail');

    const elapsed = Date.now() - start;
    assert.ok(elapsed < 250, `Expected linear O(N) runtime < 250ms, took ${elapsed}ms`);
  });

  it('refuses to overwrite symbolic links in json_to_md.mjs output directory', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatgpt-symlink-test-'));
    try {
      const sentinelFile = path.join(tmpDir, 'outside-sentinel.txt');
      fs.writeFileSync(sentinelFile, 'DO_NOT_OVERWRITE', 'utf8');

      const outDir = path.join(tmpDir, 'out');
      fs.mkdirSync(outDir, { recursive: true });

      const conv = {
        conversation_id: '11111111-1111-1111-1111-aaaa11112222',
        title: 'Symlink Target Test',
        create_time: 1731628800,
        current_node: 'a1',
        mapping: {
          u1: makeNode('u1', null, ['a1'], 'user', { content_type: 'text', parts: ['Hi'] }),
          a1: makeNode('a1', 'u1', [], 'assistant', { content_type: 'text', parts: ['Hello'] }),
        },
      };
      const expectedBase = sanitizeFilename(conv.title, conv.conversation_id, conv.create_time);
      const symlinkPath = path.join(outDir, `${expectedBase}.md`);
      fs.symlinkSync(sentinelFile, symlinkPath);

      const inFile = path.join(tmpDir, 'chat.json');
      fs.writeFileSync(inFile, JSON.stringify(conv), 'utf8');

      assert.throws(
        () => convertJsonPathToMarkdownFiles(inFile, { outDir }),
        /Refusing to write through symbolic link/
      );
      assert.equal(fs.readFileSync(sentinelFile, 'utf8'), 'DO_NOT_OVERWRITE');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
