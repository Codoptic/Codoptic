/**
 * Sample words and numbers for the web, phone and dashboard families, for tests and the gallery only. Every business,
 * name, price and figure is invented. Riverside Bakery is the gallery's business; Lark Hollow is the second page built
 * from the same sections. Slot names carry the section's prefix, so they never clash with another family's samples.
 */
import type { ChartData } from '../types';

export type WebSampleValue = string | string[] | { value: string; label: string } | Array<{ value: string; label: string }> | { columns: string[]; rows: string[][] } | ChartData;

/** Riverside Bakery: the gallery's sample and the first page. */
export const RIVERSIDE: Record<string, WebSampleValue> = {
  nav_brand: 'Riverside Bakery',
  nav_links: ['Bread', 'Pastry', 'Coffee', 'Pre-order', 'Visit'],
  nav_cta: 'Order now',
  hero_kicker: 'Open Friday to Sunday',
  hero_title: 'Sourdough and pastry baked before seven each morning',
  hero_lead: 'A small bakery on the river. We mix the dough the night before, shape it by hand and sell out most mornings.',
  hero_cta: 'Pre-order for Saturday',
  centre_kicker: 'Weekend menu',
  centre_title: 'Bread that is ready when you walk in',
  centre_lead: 'Order online, collect at the river door and take your loaf home warm. Ten varieties every Saturday.',
  centre_cta: 'See the menu',
  centre_note: 'Closed Mondays and Tuesdays',
  features_title: 'Why people come back every week',
  features_items: [
    { value: 'Mixed by hand', label: 'The dough rests overnight, so the crumb is open and the crust crisp.' },
    { value: 'Local flour', label: 'Milled within 80 km, bought from three farms we can visit.' },
    { value: 'Pre-order', label: 'Reserve your loaf online and it waits for you at the door.' },
    { value: 'Little waste', label: 'We bake to the day, and what is left goes to the food bank.' },
  ],
  pic_kicker: 'Our bakers',
  pic_title: 'Four people, one oven and a rule about butter',
  pic_lead: 'Our head baker has worked the morning shift for eleven years. She still tastes every batch of rye.',
  pic_points: ['Dough mixed at night', 'Shaped by hand at four', 'Baked in the stone oven from six'],
  pic_cta: 'Meet the team',
  numbers_title: 'The bakery in numbers',
  numbers_items: [
    { value: '1,240', label: 'loaves baked each week' },
    { value: '38', label: 'regular Saturday buyers' },
    { value: '4.9', label: 'average rating from 300 reviews' },
    { value: '12', label: 'years on the river' },
  ],
  quote_text: 'The rye is the reason we drive in from the far side of town.',
  quote_name: 'Mei Lindqvist',
  quote_role: 'Regular customer since 2019',
  prices_title: 'Subscribe to a weekly loaf',
  prices_plans: {
    columns: ['Small', 'Family', 'Office'],
    rows: [
      ['$14 a week', '$22 a week', '$60 a week'],
      ['One sourdough loaf', 'Two loaves and a seeded rye', 'Ten loaves and a pastry box'],
      ['Pause any week', 'Pause any week', 'Invoice each month'],
      ['Collect at the river door', 'Collect at the river door', 'Delivered by 7 am'],
    ],
  },
  faq_title: 'Questions we are asked most',
  faq_items: [
    { value: 'Can I pause my order?', label: 'Yes. Skip any week up to the Thursday before, with no fee.' },
    { value: 'Do you bake gluten free?', label: 'Not in this kitchen. We do not offer gluten free bread.' },
    { value: 'What if I miss my collection?', label: 'Your loaf waits until noon, then goes to the food bank.' },
  ],
  cta_title: 'Order the Saturday loaves before Thursday',
  cta_lead: 'Pre-orders close each Thursday at six. Collect from the river door on Saturday morning.',
  cta_button: 'Pre-order now',
  cta_contact: 'Riverside Bakery, 4 Quay Road · hello@riverside.example',
  footer_brand: 'Riverside Bakery',
  footer_tagline: 'Bread, pastry and coffee on the river, open Friday to Sunday.',
  footer_columns: {
    columns: ['Bakery', 'Visit', 'Help'],
    rows: [['Bread', 'Opening hours', 'Allergens'], ['Pastry', 'Find us', 'Gift cards'], ['Coffee', 'Parking', 'Contact']],
  },
  footer_legal: '© Riverside Bakery. Prices include GST.',
  steps_title: 'How a weekly loaf works',
  steps_items: ['Choose a plan on the site', 'Pick a day to pause', 'Collect at the river door'],
};

/** Lark Hollow: sensors for small farms. The second page, from the same sections. */
export const LARK: Record<string, WebSampleValue> = {
  nav_brand: 'Lark Hollow',
  nav_links: ['Sensors', 'Alerts', 'Pricing', 'Growers', 'Support'],
  nav_cta: 'Book a visit',
  hero_kicker: 'Soil sensors for small farms',
  hero_title: 'Sensors that tell growers when the soil is dry',
  hero_lead: 'One sensor per block reads the moisture every twenty minutes and sends a message when a field needs water.',
  hero_cta: 'Book a visit',
  centre_kicker: 'Seed round, spring session',
  centre_title: 'Water only where the soil is dry',
  centre_lead: 'Six trial farms cut watering by a third in their first season. Set up in an hour, with no contract.',
  centre_cta: 'See the trial results',
  centre_note: 'Figures from the trial season, six farms',
  features_title: 'Everything a block needs',
  features_items: [
    { value: 'Live moisture', label: 'A reading every twenty minutes, on your phone.' },
    { value: 'Clear alerts', label: 'A message when a field needs water, and the reason why.' },
    { value: 'Simple setup', label: 'One sensor per block, fitted in about an hour.' },
    { value: 'Shared reports', label: 'Send a weekly summary to your agronomist or a partner.' },
  ],
  pic_kicker: 'Field notes',
  pic_title: 'Built with the growers who use it',
  pic_lead: 'Our field team spent two seasons in the valley before we wrote a line of the app.',
  pic_points: ['Sensors read every twenty minutes', 'Alerts reach the phone in seconds', 'Data stays on the farm'],
  pic_cta: 'Read the field notes',
  numbers_title: 'Results from the trial',
  numbers_items: [
    { value: '2.4m', label: 'litres of water saved' },
    { value: '38', label: 'trial sites' },
    { value: '91%', label: 'kept after a year' },
  ],
  quote_text: 'We stopped guessing when to water, and the crop showed the difference within a month.',
  quote_name: 'Tom Adair',
  quote_role: 'Grower, six hectares of berries',
  prices_title: 'Plans for every block',
  prices_plans: {
    columns: ['Starter', 'Grower', 'Estate'],
    rows: [
      ['$19 a month', '$49 a month', '$119 a month'],
      ['Up to 10 sensors', 'Up to 50 sensors', 'Unlimited sensors'],
      ['Alerts on your phone', 'Alerts and weekly reports', 'Reports and a field advisor'],
      ['No contract', 'No contract', 'Annual plan, billed monthly'],
    ],
  },
  faq_title: 'Questions from growers',
  faq_items: [
    { value: 'Who can join the trial?', label: 'Any grower with a field of at least one acre.' },
    { value: 'Do I need a contract?', label: 'No. Each month is billed on its own.' },
    { value: 'Is my data shared?', label: 'Only with you, unless you invite a partner.' },
  ],
  cta_title: 'Put a sensor in your first block this month',
  cta_lead: 'Book a visit and our field team will walk your land with you, at no cost.',
  cta_button: 'Book a visit',
  cta_contact: 'Lark Hollow, Valley Road · hello@larkhollow.example',
  footer_brand: 'Lark Hollow',
  footer_tagline: 'Soil moisture sensors for growers who want to water less and know more.',
  footer_columns: {
    columns: ['Product', 'Company', 'Help'],
    rows: [['Sensors', 'About us', 'Setup guide'], ['Alerts', 'Field notes', 'Contact us'], ['Pricing', 'Careers', 'Privacy']],
  },
  footer_legal: '© Lark Hollow. Prices exclude GST.',
  steps_title: 'How a block gets its sensor',
  steps_items: ['Fit a sensor in each block', 'Read the moisture on the app', 'Water only where it is dry'],
};


/** Phone screens for the same made-up bakery app: Riverside Bakery's order app. */
export const PHONE_APP: Record<string, WebSampleValue> = {
  ph_home_greeting: 'Good morning, Ari',
  ph_home_main: { value: '$180', label: 'Left in your weekly plan' },
  ph_home_stack: ['Saturday loaves, two sourdough', 'Pre-order closes Thursday at six', 'Your pass covers pastry too'],
  ph_home_tabs: ['Home', 'Search', 'Messages', 'Account'],
  ph_list_title: 'Your orders',
  ph_list_search: 'Search orders',
  ph_list_group: 'This week',
  ph_list_rows: [
    { value: '$14', label: 'Weekly sourdough' },
    { value: '$9', label: 'Seeded rye loaf' },
    { value: '$6', label: 'Almond croissant' },
    { value: '$22', label: 'Family box, Saturday' },
  ],
  ph_detail_picture: 'sample-picture',
  ph_detail_title: 'Sourdough, seeded and rye',
  ph_detail_figure: { value: '$14', label: 'a week, Small plan' },
  ph_detail_body: 'Mixed the night before and shaped by hand. Two loaves a week, with a seeded rye on Saturdays.',
  ph_detail_cta: 'Pre-order',
  ph_form_title: 'Your details',
  ph_form_fields: [{ value: 'Ari Patel', label: 'Name' }, { value: 'ari.riverside.example', label: 'Email' }],
  ph_form_error: 'Add an @ sign, like name@example.com.',
  ph_form_cta: 'Save details',
  ph_empty_title: 'No orders yet',
  ph_empty_lead: 'Your loaves will show here after your first weekend order.',
  ph_empty_cta: 'Browse the menu',
  ph_success_title: 'Order placed',
  ph_success_lead: 'Your loaves wait at the river door on Saturday from eight.',
  ph_success_figure: { value: '#4821', label: 'Order number' },
  ph_success_cta: 'View my order',
  ph_settings_title: 'Settings',
  ph_settings_group: 'Notifications',
  ph_settings_items: ['Pick-up reminders', 'Weekly order texts', 'Offers and new bakes', 'Share my plan'],
  ph_settings_note: 'Reminders arrive on Thursday at five.',
  ph_chat_title: 'Riverside Bakery',
  ph_chat_messages: ['Your rye is ready to collect.', 'Thanks, I will be there by nine.', 'We have one seeded loaf left today.'],
  ph_chat_input: 'Message the bakery',
  ph_signin_title: 'Sign in',
  ph_signin_lead: 'Use the email you order with.',
  ph_signin_fields: [{ value: 'name@example.com', label: 'Email' }, { value: 'Your password', label: 'Password' }],
  ph_signin_cta: 'Sign in',
  ph_signin_link: 'Create an account',
};


/** Dashboard samples for the bakery's sales. Table arithmetic is right: price times sold equals total. */
const DASHBOARD: Record<string, WebSampleValue> = {
  dash_title: 'Riverside Bakery, this season',
  dash_kpis: [
    { value: '1,240', label: 'orders this week' },
    { value: '96%', label: 'collected on time' },
    { value: '38', label: 'regular buyers' },
    { value: '4.6', label: 'average rating' },
  ],
  dash_trend: {
    title: 'Sales by month, this year and last', kind: 'line', labels: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug'], unit: '$',
    values: [410, 455, 430, 520, 560, 540, 610, 640],
    series: [
      { name: 'This year', values: [410, 455, 430, 520, 560, 540, 610, 640] },
      { name: 'Last year', values: [380, 400, 415, 450, 490, 500, 520, 560] },
    ],
  },
  dash_bars: { title: 'Sales by weekday', kind: 'bars', labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], unit: '$', values: [120, 140, 150, 160, 210, 260, 190] },
  dash_table: {
    columns: ['Product', 'Price', 'Sold', 'Total'],
    rows: [['Sourdough', '$7', '80', '$560'], ['Seeded rye', '$9', '40', '$360'], ['Croissant', '$5', '60', '$300'], ['Pastry box', '$22', '12', '$264']],
  },
  metric_title: 'Loaves sold each week',
  metric_now: { value: '1,240', label: 'this week, all shops' },
  metric_trend: {
    title: 'Loaves sold per week, this year and last', kind: 'line', labels: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug'], unit: '',
    values: [980, 1020, 1010, 1100, 1160, 1140, 1210, 1240],
    series: [
      { name: 'This year', values: [980, 1020, 1010, 1100, 1160, 1140, 1210, 1240] },
      { name: 'Last year', values: [900, 930, 960, 980, 1010, 1040, 1070, 1090] },
    ],
  },
  metric_note: 'Sales rose after the spring menu and held through the summer. Last year is the dashed line.',
  split_title: 'Riverside Bakery, weekly review',
  split_kpis: [
    { value: '$8,420', label: 'sales this week' },
    { value: '1,240', label: 'loaves baked' },
    { value: '3.1%', label: 'left unsold' },
  ],
  split_trend: {
    title: 'Daily sales, this week against last', kind: 'line', labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], unit: '$',
    values: [1020, 1080, 1110, 1160, 1490, 1870, 1690],
    series: [
      { name: 'This week', values: [1020, 1080, 1110, 1160, 1490, 1870, 1690] },
      { name: 'Last week', values: [980, 1040, 1070, 1120, 1380, 1760, 1600] },
    ],
  },
  split_table: {
    columns: ['Day', 'Orders', 'Sales', 'Unsold'],
    rows: [['Friday', '212', '$1,490', '$22'], ['Saturday', '268', '$1,870', '$18'], ['Sunday', '241', '$1,690', '$31']],
  },
  grid_title: 'Riverside Bakery, operations',
  grid_trend: {
    title: 'Orders per week, last eight weeks', kind: 'line', labels: ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8'], unit: '',
    values: [1010, 1060, 1040, 1120, 1180, 1150, 1220, 1240],
    series: [
      { name: 'Orders', values: [1010, 1060, 1040, 1120, 1180, 1150, 1220, 1240] },
      { name: 'Target', values: [1000, 1000, 1050, 1050, 1100, 1100, 1150, 1150] },
    ],
  },
  grid_bars: { title: 'Loaves sold by type this week', kind: 'bars', labels: ['Sourdough', 'Rye', 'Brioche', 'Baguette', 'Bagel'], unit: '', values: [460, 210, 180, 150, 90] },
  grid_table: {
    columns: ['Shop', 'Orders', 'Waste'],
    rows: [['River door', '640', '2%'], ['Market stall', '380', '4%'], ['Online pick-up', '220', '1%']],
  },
  grid_alerts: ['Rye flour is due Thursday, order by Tuesday', 'Oven two is booked for service on Friday at seven', 'Saturday pre-orders are 12 above last week'],
};

/** The sample for a slot, when this file has one. The gallery and the tests read the Riverside sample. */
export function webSample(name: string): WebSampleValue | undefined {
  return RIVERSIDE[name] ?? PHONE_APP[name] ?? DASHBOARD[name];
}
