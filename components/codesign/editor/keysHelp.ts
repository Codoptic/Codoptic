/**
 * The keys the editor answers, in groups, for the help sheet. The words are plain. A test checks the keys named here are the
 * ones the editor handles, so the sheet cannot drift from the shortcuts.
 */
export const KEY_GROUPS: Array<{ title: string; rows: Array<[string, string]> }> = [
  {
    title: 'Select',
    rows: [
      ['Click', 'Select an element, or a board'],
      ['Double-click', 'Go one level into a group, or edit words in place'],
      ['Shift-click', 'Add to or take from the selection'],
      ['⌘A', 'Select everything on the board'],
      ['Esc', 'Go one level out, then clear the selection'],
    ],
  },
  {
    title: 'Change',
    rows: [
      ['⌘Z', 'Take back the last change'],
      ['⇧⌘Z', 'Put back the change that was taken back'],
      ['⌘D', 'Duplicate the selection'],
      ['⌘C and ⌘V', 'Copy and paste boards'],
      ['⌫', 'Delete the selection'],
      ['←  →  ↑  ↓', 'Nudge the selection by 1 px (Shift for 10 px)'],
    ],
  },
  {
    title: 'Arrange',
    rows: [
      ['⌘G', 'Group the selected elements'],
      ['⇧⌘G', 'Ungroup the selected group'],
      ['⌘]', 'Bring the element forward one place'],
      ['⌘[', 'Send the element back one place'],
      ['⇧⌘L', 'Lock or unlock the selection'],
    ],
  },
  {
    title: 'Add',
    rows: [
      ['T', 'Add text, and type straight away'],
      ['R', 'Add a rectangle'],
      ['O', 'Add a circle'],
      ['L', 'Add a line'],
      ['A', 'Add an arrow'],
      ['I', 'Open the Insert menu, then press a letter in it: P picture, I icon, B bars, N line chart, D donut chart, G table'],
      ['Enter', 'Rename the selected board'],
    ],
  },
  {
    title: 'Boards and view',
    rows: [
      ['⌥ →', 'Jump to the next board'],
      ['⌥ ←', 'Jump to the previous board'],
      ['Space, drag', 'Move the view'],
      ['+', 'Zoom in'],
      ['-', 'Zoom out'],
      ['⇧1', 'Fit the page'],
      ['⇧0', 'Show at 100 per cent'],
      ['?', 'Show this list'],
    ],
  },
];
