/**
 * Phone screens with little content: each rule is read from the built tree, so no browser is needed.
 * The screen's own children are checked in order, so "at the bottom" means the last content child before the home area.
 */
import { describe, expect, it } from 'vitest';
import type { DesignElement, DesignNode } from '../../types';
import { fillLayout } from '../fill';
import { THEMES } from '../themes';
import { sampleContent } from './samples';
import { findLayout } from '../catalogue';

const THEME = THEMES[0]!.id;

function build(id: string, edit: (c: Record<string, unknown>) => void = () => {}, least = true) {
  const l = findLayout(id)!;
  const content = sampleContent(l, 'short', false, false) as Record<string, unknown>;
  if (!least) Object.assign(content, sampleContent(l, 'typical', true, true));
  edit(content);
  return fillLayout(id, { theme: THEME, size: 'phone', content: content as never });
}

function treeOf(id: string, edit?: (c: Record<string, unknown>) => void, least = true): DesignElement {
  const r = build(id, edit, least);
  if (!r.ok) throw new Error(r.errors.join(' | '));
  return r.root;
}

function find(node: DesignNode, id: string): DesignElement | undefined {
  if ('text' in node) return undefined;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const hit = find(child, id);
    if (hit) return hit;
  }
  return undefined;
}

/** Content children of the screen: everything except the home-indicator spacer. */
function screenChildren(root: DesignElement): DesignElement[] {
  return (root.children ?? []).filter((c): c is DesignElement => !('text' in c) && c.id !== 'home-area');
}

const px = (v: unknown) => Number(String(v).replace('px', ''));

describe('phone-home: least content grows the hero and shows a next step', () => {
  it('the least content includes at least two quick cards under the hero', () => {
    const root = treeOf('phone-home');
    expect(find(root, 'stack-card-0')).toBeDefined();
    expect(find(root, 'stack-card-1')).toBeDefined();
  });

  it('the hero card is tall enough to read as the main thing on the screen', () => {
    const root = treeOf('phone-home');
    const card = find(root, 'main-card')!;
    expect(px(card.style['min-height'])).toBeGreaterThanOrEqual(200);
  });
});

describe('phone-list: a short list still reads as a list', () => {
  it('refuses fewer than three rows and names the minimum', () => {
    const r = build('phone-list', (c) => {
      c.ph_list_rows = (c.ph_list_rows as unknown[]).slice(0, 2);
    });
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.errors.join(' ')).toMatch(/at least 3|3 to 8|3 rows/i);
  });

  it('ends with a clear add button in the thumb zone, the last content child before the home area', () => {
    const root = treeOf('phone-list');
    const kids = screenChildren(root);
    expect(kids[kids.length - 1]!.id).toBe('add-button');
    expect(find(root, 'add-button')).toBeDefined();
  });
});

describe('phone-settings: a settings screen has at least four options in one or two groups', () => {
  it('refuses fewer than four options', () => {
    const r = build('phone-settings', (c) => {
      c.ph_settings_items = (c.ph_settings_items as string[]).slice(0, 3);
    });
    expect(r.ok).toBe(false);
  });

  it('draws four options in two groups', () => {
    const root = treeOf('phone-settings', (c) => {
      c.ph_settings_items = ['Notifications', 'Sounds', 'Dark mode', 'Language'];
    }, false);
    expect(find(root, 'settings-group-0')).toBeDefined();
    expect(find(root, 'settings-group-1')).toBeDefined();
  });
});

describe('phone-detail: a picture or colour block fills the top 40%, the main button sits at the bottom', () => {
  it('draws a block of at least 40% of the 844 px screen with no picture given', () => {
    const root = treeOf('phone-detail');
    const block = find(root, 'detail-visual')!;
    expect(px(block.style.height)).toBeGreaterThanOrEqual(0.4 * 844);
  });

  it('keeps the main button as the last content child when given', () => {
    const root = treeOf('phone-detail', (c) => {
      c.ph_detail_cta = 'Book now';
    }, false);
    const kids = screenChildren(root);
    expect(kids[kids.length - 1]!.id).toBe('ph_detail_cta-button');
  });
});

describe('phone-form: the main button goes to the bottom of the screen', () => {
  it('refuses fewer than three fields', () => {
    const r = build('phone-form', (c) => {
      c.ph_form_fields = (c.ph_form_fields as unknown[]).slice(0, 2);
    });
    expect(r.ok).toBe(false);
  });

  it('puts the button last, at the foot of the screen', () => {
    const root = treeOf('phone-form');
    const kids = screenChildren(root);
    expect(kids[kids.length - 1]!.id).toBe('ph_form_cta-button');
  });
});

describe('phone-chat: messages start under the header with a day label', () => {
  it('refuses fewer than four messages', () => {
    const r = build('phone-chat', (c) => {
      c.ph_chat_messages = (c.ph_chat_messages as string[]).slice(0, 3);
    });
    expect(r.ok).toBe(false);
  });

  it('places a day label right after the header, before the first message', () => {
    const root = treeOf('phone-chat', undefined, false);
    const kids = screenChildren(root);
    expect(kids[0]!.id).toBe('chat-header');
    expect(kids[1]!.id).toBe('chat-day');
    expect(kids[2]!.id).toBe('chat-thread');
  });

  it('keeps the composer at the bottom', () => {
    const root = treeOf('phone-chat');
    const kids = screenChildren(root);
    expect(kids[kids.length - 1]!.id).toBe('chat-input');
  });
});

describe('phone-signin: a centred group with the app mark above it', () => {
  it('draws the mark above the title', () => {
    const root = treeOf('phone-signin');
    const kids = screenChildren(root);
    expect(kids[0]!.id).toBe('signin-mark');
    expect(kids[1]!.id).toBe('signin-head');
  });

  it('centres the group on the screen', () => {
    const root = treeOf('phone-signin');
    expect(root.style['justify-content']).toBe('center');
  });
});

const withTabs = (c: Record<string, unknown>) => {
  c.ph_home_tabs = ['Home', 'Search', 'Messages', 'Settings'];
};

describe('tab bars: an icon for every tab, all on one line, at the bottom', () => {
  it('gives every tab an icon, even when its words name none', () => {
    const root = treeOf('phone-home', (c) => {
      c.ph_home_tabs = ['Today', 'Zebra', 'Stuff', 'Other'];
    });
    for (let i = 0; i < 4; i++) {
      const icon = find(root, `tab-icon-${i}`);
      expect(icon, `tab-icon-${i}`).toBeDefined();
      expect((icon!.children ?? []).length).toBeGreaterThan(0);
    }
  });

  it('keeps every tab label on one line', () => {
    const root = treeOf('phone-home', withTabs);
    const bar = find(root, 'tab-bar')!;
    expect(bar.style['flex-direction']).toBe('row');
    for (let i = 0; i < 4; i++) {
      const label = find(root, `tab-label-${i}`)!;
      expect(label.style['white-space']).toBe('nowrap');
    }
  });

  it('stays at the bottom of the home screen', () => {
    const root = treeOf('phone-home', withTabs);
    const kids = screenChildren(root);
    expect(kids[kids.length - 1]!.id).toBe('tabs-wrap');
  });
});
