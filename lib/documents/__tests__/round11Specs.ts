/** Test files only: five made-up documents for the look review. Every name, figure and place is invented. */
import type { DocumentModel } from '../model';

/** A typical six-slide deck: cover, text, list, bar chart, table and next steps. */
export const typicalDeck: DocumentModel = {
  kind: 'deck',
  title: 'Riverside Shared Garden Plan',
  theme: 'field',
  pages: [
    { title: 'Riverside Shared Garden Plan', blocks: [{ type: 'text', text: 'An invented plan for a made-up site' }] },
    { title: 'Why the garden matters', blocks: [{ type: 'text', text: 'Residents asked for fresh food close to home and a place to meet.' }] },
    { title: 'What we will build', blocks: [{ type: 'bullets', items: ['Twelve raised beds', 'A rainwater tank', 'A shared tool shed', 'Paths for wheelchairs'] }] },
    { title: 'Cost by item', blocks: [{ type: 'chart', kind: 'bar', categories: ['Beds', 'Tank', 'Shed', 'Paths'], series: [{ name: 'Cost', values: [7200, 3100, 2400, 1800] }] }] },
    { title: 'Budget summary', blocks: [{ type: 'table', header: ['Item', 'Cost', 'Share'], rows: [['Raised beds', '$7,200', '47%'], ['Rainwater tank', '$3,100', '20%'], ['Tool shed', '$2,400', '16%'], ['Paths', '$1,800', '12%'], ['Contingency', '$600', '4%']] }] },
    { title: 'Next steps', blocks: [{ type: 'bullets', items: ['Confirm the site with the council', 'Order the tank by March', 'Hold the first working bee'] }] },
  ],
};

/** A hard deck: long names, a two-line title, a ten-row table, empty optional fields, accents and Japanese text. */
export const hardDeck: DocumentModel = {
  kind: 'deck',
  title: 'Ōmori Eastern Riverside Community Vegetable Co-operative Renewal Programme 2027',
  theme: 'editorial',
  pages: [
    { title: 'Ōmori Eastern Riverside Community Vegetable Co-operative Renewal Programme', blocks: [{ type: 'text', text: '' }] },
    { title: 'Zoë Müller-Ñúñez and the Ångström team: 東京の庭園計画', blocks: [{ type: 'text', text: 'Naïve café owners, señora García, and 林さん share one plot.' }, { type: 'bullets', items: ['Nº 1 — Réseau d’eau', '東京都の補助金を申請する', 'A very long item name that goes on and on to test how the wrapping of a single bullet behaves'] }] },
    { title: 'Ten suppliers and their quotes', blocks: [{ type: 'table', header: ['Supplier', 'Trade', 'Quote', 'Status'], rows: [
      ['Ōkawa Timber & Co.', 'Carpentry', '$4,200', 'Accepted'],
      ['Müller Irrigation', 'Plumbing', '$3,150', 'Pending'],
      ['Ñúñez Soil Supply', 'Soil', '$880', 'Accepted'],
      ['林 建設', 'Paths', '$2,310', 'Pending'],
      ['Riverside Fencing Pty', 'Fencing', '$1,740', 'Accepted'],
      ['Green Bay Nursery', 'Plants', '$1,225', 'Pending'],
      ['Harbour Electrical', 'Lighting', '$960', 'Declined'],
      ['Café Señor Tools', 'Tools', '$655', 'Accepted'],
      ['Eastside Signage', 'Signs', '', 'Pending'],
      ['Ångström Glass Works', 'Shelter', '$2,020', 'Accepted'],
    ] }] },
    { title: 'Notes', blocks: [{ type: 'text', text: '' }] },
  ],
};

/** A realistic twelve-slide deck: a community garden asking a council for a grant. */
export const grantDeck: DocumentModel = {
  kind: 'deck',
  title: 'Maple Street Community Garden: Grant Request',
  subtitle: 'Prepared for the City Council Community Grants Panel',
  theme: 'field',
  pages: [
    { title: 'Maple Street Community Garden: Grant Request', blocks: [{ type: 'text', text: 'Grant request to the City Council, made-up figures for a sample' }] },
    { title: 'The problem', blocks: [{ type: 'text', text: 'Residents have no shared growing space within walking distance of the flats on Maple Street.' }, { type: 'bullets', items: ['Four hundred households live within 500 metres', 'The nearest allotment has a waiting list of three years', 'Fresh food costs more at the local shops'] }] },
    { title: 'Four hundred households, no garden', blocks: [{ type: 'stat', value: '412', label: 'households within 500 metres of the vacant lot' }] },
    { title: 'Waiting for a plot', blocks: [{ type: 'chart', kind: 'line', categories: ['2022', '2023', '2024', '2025', '2026'], series: [{ name: 'People on the waiting list', values: [88, 104, 131, 152, 170] }] }] },
    { title: 'Where the money goes', blocks: [{ type: 'chart', kind: 'bar', categories: ['Beds', 'Water', 'Fence', 'Shed', 'Paths'], series: [{ name: 'Cost', values: [18000, 9500, 7200, 6100, 4800] }] }] },
    { title: 'Costs and sources', blocks: [{ type: 'table', header: ['Item', 'Cost', 'Source'], rows: [['Raised beds (24)', '$18,000', 'Grant'], ['Rainwater tank', '$9,500', 'Grant'], ['Fence and gate', '$7,200', 'Council in-kind'], ['Tool shed', '$6,100', 'Grant'], ['Paths and seating', '$4,800', 'Members'], ['Total', '$45,600', '']] }] },
    { title: 'Two ways to start the garden', blocks: [{ type: 'table', header: ['Option', 'Cost', 'Time to open'], rows: [['Full build', '$45,600', 'Nine months'], ['Phased build', '$28,000', 'Four months']] }] },
    { title: 'A neighbour speaks', blocks: [{ type: 'quote', text: 'My children will eat tomatoes they picked themselves. That is worth a great deal to us.', by: 'Invented Resident, Maple Street' }] },
    { title: 'Timeline', blocks: [{ type: 'bullets', items: ['March: council decision', 'April: site clearing and soil test', 'June: beds and tank installed', 'August: first working bee and opening day'] }] },
    { title: 'Who will run the garden', blocks: [{ type: 'table', header: ['Name', 'Role'], rows: [['Ava Kim', 'Coordinator'], ['Sam Okafor', 'Treasurer'], ['Lee Brandt', 'Build lead']] }] },
    { title: 'Next steps', blocks: [{ type: 'bullets', items: ['Council approves the grant request', 'We sign the site licence', 'We hold the first working bee'] }] },
    { title: 'Thank you', blocks: [{ type: 'text', text: 'Questions and site visits welcome. Contact the coordinator through the residents group.' }] },
  ],
};

/** A typical A4 flyer: a title, a short list of three to five items and a notice figure. */
export const typicalFlyer: DocumentModel = {
  kind: 'poster',
  title: 'Spring Seed Swap',
  poster: { size: 'A4', orientation: 'portrait' },
  theme: 'field',
  pages: [
    { title: 'Spring Seed Swap', blocks: [{ type: 'text', text: 'Bring seeds, take seeds, share a cup of tea.' }, { type: 'bullets', items: ['10 am: welcome and seed table', '11 am: tomato planting talk', '12 pm: shared lunch', '1 pm: take home a seedling'] }, { type: 'stat', value: 'Free entry', label: 'Saturday 14 September, Maple Street Hall' }] },
  ],
};

/** A flyer with little content: a title and one line. */
export const littleFlyer: DocumentModel = {
  kind: 'poster',
  title: 'Open Gate Day',
  poster: { size: 'A4', orientation: 'portrait' },
  theme: 'plain',
  pages: [{ title: 'Open Gate Day', blocks: [{ type: 'text', text: 'Come and see the garden.' }] }],
};
