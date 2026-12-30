/**
 * Extra sample content for the slide and print families only. Every name, place, number and price is invented.
 * Read by samples.ts. Whole phrases and sentences, never cut.
 */
import type { Scenario } from './samples';

type Pool = Record<string, string>;

/** Words for the printed pages and the wall of facts, in each invented world. */
export const PAGES_POOL: Record<Scenario, Pool> = {
  farm: {
    page_no: '2',
    large: "Sensors are read every twenty minutes, so a dry field is found the same day.",
    small_a: "Live moisture on the phone",
    small_b: "One sensor per block",
    before_label: "Before",
    after_label: "After",
    before_head: "Water by the calendar",
    after_head: "Water where it is dry",
    action: "Book a site visit",
    running: 'Lark Hollow annual report',
    highlight: 'Repeat orders rose faster than new customers joined in spring',
    pull: 'We stopped guessing when to water, and the crop showed the difference within a month.',
    note: 'Figures cover the trial season only, from six invented farms in one valley.',
  },
  bakery: {
    page_no: '2',
    large: "Dough is mixed the evening before, so the first loaves are out by six.",
    small_a: "Fresh every morning",
    small_b: "Pre-order online",
    before_label: "Before",
    after_label: "After",
    before_head: "Baked at the same time each day",
    after_head: "Baked to the pre-order list",
    action: "Order before Friday night",
    running: 'Riverside Bakery autumn report',
    highlight: 'Pre-orders doubled in the two months after the weekend market opened',
    pull: 'Dough mixed the evening before tastes better, and our regulars can tell the difference.',
    note: 'Sales are from the bakery till and the online order page, invented for this sample.',
  },
  festival: {
    page_no: '2',
    large: "Four stages sit along the old wharf, and the lantern walk joins them.",
    small_a: "Free entry all weekend",
    small_b: "Family day is free",
    before_label: "Before",
    after_label: "After",
    before_head: "Stages ran to a fixed clock",
    after_head: "Stages run to the river tide",
    action: "Buy a wristband by Friday",
    running: 'Lantern Fair programme',
    highlight: 'Family day drew more visitors than the night market in every year',
    pull: 'The river is the stage, and the lanterns do the rest of the work.',
    note: 'Visitor counts are estimates from gate scans, invented for this sample.',
  },
  savings: {
    page_no: '2',
    large: "Members can pause a plan for a month without losing what they have saved.",
    small_a: "Pause any time",
    small_b: "No fee in year one",
    before_label: "Before",
    after_label: "After",
    before_head: "Fixed plans only",
    after_head: "Plans you can change",
    action: "Open a plan this week",
    running: 'Larkfield Savings annual report',
    highlight: 'Arrears fell for the third year as members chose smaller monthly plans',
    pull: 'Members who save every month are the ones who come back and bring a friend.',
    note: 'Rates and balances are invented for this sample and do not describe a real institution.',
  },
  bike: {
    page_no: '2',
    large: "Every bike has lights and a bell, and the docks show which ones are charged.",
    small_a: "Live dock map",
    small_b: "Monthly pass",
    before_label: "Before",
    after_label: "After",
    before_head: "Bikes sat at one dock",
    after_head: "Bikes move with the riders",
    action: "Get a monthly pass",
    running: 'Harbour Bikes quarterly review',
    highlight: 'Trips on the harbour loop rose through the winter months',
    pull: 'A bike that is charged and waiting at the dock is the whole service in one line.',
    note: 'Trip counts come from the app and the dock sensors, invented for this sample.',
  },
};

/** Paragraphs for the text page, four to six per scenario, each under 260 characters. */
export const PAGES_ITEMS: Partial<Record<Scenario, Record<string, string[]>>> = {
  farm: {
    before_items: ["Water on a fixed timetable", "Guesses about dry patches", "Crews drive every field each week"],
    after_items: ["Water only where the soil is dry", "Alerts reach the phone in seconds", "Crews visit the fields that need them"],
    paragraphs: [
      'The team spent two weeks each quarter with growers, then turned what it heard into one small change to the product.',
      'Each change was tested on a few sites before it reached the rest. Growers asked for clearer alerts, so the message now says why a block needs water.',
      'Water use fell on the sites that kept the sensors for a full season. The sites that stopped early did not see the same drop.',
      'Next year the team will add a shared view for growers who work the same valley, and it will publish the method alongside the results.',
    ],
  },
  bakery: {
    before_items: ["Trays baked at one time each morning", "Loaves left over by lunch", "Pre-orders taken by phone only"],
    after_items: ["Batches timed to the pre-order list", "Fewer loaves thrown out", "Pre-orders taken on the website"],
    paragraphs: [
      'The weekend market gave the bakery a second morning each week, and most of the early sales came from people who had ordered ahead.',
      'Staff moved the shaping to four in the morning so the loaves were ready when the doors opened. Waste fell as a result.',
      'Customers asked for seeded rye on Saturdays, so the bakery now bakes a fixed batch and sells out before lunch most weeks.',
      'The plan for the coming season is to keep the market small, keep pre-orders open, and review the oven schedule each month.',
    ],
  },
  festival: {
    before_items: ["Stages on a fixed clock", "Gaps between sets nobody could fill", "Lost children found late"],
    after_items: ["Sets follow the river tide", "Thirty minutes between each set", "Meeting point at the info tent"],
    paragraphs: [
      'The fair ran for three nights on the old wharf, with four stages and a lantern walk that followed the water.',
      'Volunteers counted visitors at each gate. Most of the crowd came on the Saturday, and the family day was the busiest of the weekend.',
      'Stage two ran late on the Friday, so the schedule now leaves a thirty minute gap between sets.',
      'The committee will meet in the new year to decide the dates and the budget, and it will publish both before the tickets go on sale.',
    ],
  },
  savings: {
    before_items: ["One plan size for every member", "Missed payments found late", "Statements posted each quarter"],
    after_items: ["Plans that members can resize", "Early calls when a payment is missed", "Statements online every month"],
    paragraphs: [
      'Members opened more plans this year than last, and most chose a smaller monthly amount that they could keep up in a hard month.',
      'Arrears fell in every branch for three quarters. The branches that called members early saw the largest fall.',
      'The society kept its fees low and did not raise the rate on savings accounts, which the board says was a deliberate choice.',
      'The board will review the plans each quarter and publish what it changed, so members can see the reasons behind each decision.',
    ],
  },
  bike: {
    before_items: ["One dock at each end of the loop", "Bikes left where riders stopped", "Faults reported by phone"],
    after_items: ["A dock every second corner", "Bikes moved back by the crew", "Faults reported in the app"],
    paragraphs: [
      'The harbour loop now has a dock at every second corner, and riders can finish a trip at any dock that has a free slot.',
      'Trips rose through the winter, mostly on fine weekends. The busiest dock was the one beside the ferry terminal.',
      'Two docks were moved after riders reported that they were always full. The new positions have fewer complaints.',
      'Next season the service will add lights to every bike and a monthly pass for riders who use the loop each week.',
    ],
  },
};

/** Numbers for the wall of facts: six facts in each world, each value and label short. */
export const PAGES_NUMBERS: Record<string, Array<{ value: string; label: string }>> = {
  facts: [
    { value: '1,240', label: 'sensors installed across the valley' },
    { value: '96%', label: 'readings received on time' },
    { value: '38', label: 'trial sites still running' },
    { value: '4.6', label: 'average rating from growers' },
    { value: '2.4m', label: 'litres of water saved this season' },
    { value: '91%', label: 'of growers renewed after one year' },
  ],
};

/** Tables for the printed pages. Each table is invented and its arithmetic is right. */
export const PAGES_TABLES: Record<string, { columns: string[]; rows: string[][] }> = {
  next: {
    columns: ['Date', 'Action', 'Owner'],
    rows: [
      ['14 July', 'Confirm the pilot sites', 'Harper Lynd'],
      ['21 July', 'Sign the partner agreement', 'Mira Calder'],
      ['4 August', 'Publish the first results', 'Tom Adair'],
      ['18 August', 'Review the budget with the board', 'Noor Ellery'],
      ['1 September', 'Start the second season', 'Harper Lynd'],
      ['15 September', 'Report back to members', 'Mira Calder'],
    ],
  },
  rows: {
    columns: ['Item', 'Price'],
    rows: [
      ['Sourdough loaf', '$8.50'], ['Seeded rye', '$9.00'], ['Almond croissant', '$5.50'], ['Ham and cheese roll', '$7.20'],
      ['Cinnamon scroll', '$4.80'], ['Plain baguette', '$4.00'], ['Focaccia slab', '$6.40'], ['Brown roll, pack of four', '$5.00'],
      ['Fruit loaf', '$7.90'], ['Pain au chocolat', '$5.20'], ['Lemon tart', '$6.80'], ['Apple turnover', '$5.60'],
      ['Flat white', '$4.20'], ['Long black', '$3.80'], ['Chai latte', '$4.90'], ['Hot chocolate', '$4.50'],
      ['Cold brew', '$5.40'], ['Orange juice', '$5.00'], ['Mineral water', '$3.00'], ['Filter coffee', '$3.60'],
      ['Weekend box, small', '$28.00'], ['Weekend box, large', '$42.00'], ['Birthday cake, 20 cm', '$55.00'], ['Gift card', '$25.00'],
      ['Cookie, double choc', '$3.40'], ['Banana bread slice', '$4.10'], ['Granola jar', '$12.00'], ['Jam, 250 g', '$9.50'],
      ['Bread knife, serrated', '$32.00'], ['Tote bag, linen', '$15.00'],
    ],
  },
};
