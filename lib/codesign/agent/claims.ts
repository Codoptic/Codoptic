/**
 * Claims a board makes that the person's words may not support: a number written in words ("ten-year battery life", "zero churn",
 * "three root depths", "decades of expertise"), a result ("proven", "award-winning", "saves water"), a status ("leading", "certified",
 * "patented"), a specification ("solar powered", "battery life", "accurate to", "IP67", "LoRaWAN", "installs in minutes", "no trenching")
 * or a superlative ("the best", "the only one"). A general statement about the field is not a claim ("orchards are often watered by
 * feel", "leading to water waste", "Most irrigation decisions are made by feel"). Each claim is a sample unless the brief holds it.
 * Pure: regular expressions only, so the check runs on every board without a model call.
 */

const NUMBER_WORD = '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|hundred)';
const UNIT = '(?:years?|months?|weeks?|days?|hours?|minutes?)';
const COUNTED = '(?:hundreds|thousands|dozens|millions|decades|centuries)';

/** Every rule is global, so each match is one claim. The matched words are the claim's text on the board. */
export const CLAIM_RULES: readonly RegExp[] = [
  // A number in words with its unit: "ten-year battery life", "twelve months", "Two-year warranty", "under five minutes".
  new RegExp(`(?<!\\w)${NUMBER_WORD}[- ]${UNIT}(?:[- ](?:battery life|warranty|life|old|deployments?|of use))?(?!\\w)`, 'gi'),
  // A number in words with a count of things: "three root depths", "three sensors".
  new RegExp(`(?<!\\w)${NUMBER_WORD}[- ](?:root )?(?:depths?|sensors?|zones?|readings?|nodes?|probes?)(?!\\w)`, 'gi'),
  // Counted in bulk: "hundreds of farms", "thousands of acres", "dozens of growers", "decades of combined expertise".
  new RegExp(`(?<!\\w)${COUNTED}\\s+of\\s+(?:[\\w-]+\\s+){0,2}?(?:farms?|growers?|orchards?|acres?|customers?|clients?|sensors?|hectares?|trees?|years?|experience|expertise|know-how)(?!\\w)`, 'gi'),
  // Zero or none of a bad thing: "zero churn", "no churn", "zero downtime".
  /(?<!\w)(?:zero|no)\s+(?:churn|downtime|defects|losses|failures|complaints|returns)(?!\w)/gi,
  // A result or a status the brief would have to give.
  /(?<!\w)(?:proven|award[- ]winning|patented|certified|trusted by|world[- ]class|industry[- ]first|first[- ]ever|best[- ]in[- ]class|guaranteed?)(?!\w)/gi,
  /(?<!\w)leading(?!\s+to\b)(?!\w)/gi,
  /(?<!\w)the\s+(?:best|fastest|only)(?:\s+(?:one|soil\s+sensor|sensor|on the market|that))?(?!\w)/gi,
  /(?<!\w)fastest(?!\w)/gi,
  /(?<!\w)rapid\s+(?:adoption|growth)(?!\w)/gi,
  /(?<!\w)recurring\s+revenue(?!\w)/gi,
  // A result on the farm: "save water", "cuts costs", "doubled their yields", "driving recurring revenue".
  /(?<!\w)(?:saves?|saving|cuts?|reduces?|boosts?|doubles?|doubled|increases?|improves?|driving)\s+(?:[\w-]+\s+)?(?:water|costs?|money|time|labou?r|yields?|waste|use|losses|revenue|savings)(?!\w)/gi,
  /(?<!\w)proven\s+water\s+savings(?!\w)/gi,
  // A specification: a power source, a battery, a radio or network, a standard, an accuracy.
  /(?<!\w)(?:solar|battery|mains|wind)[- ]powered(?!\w)/gi,
  /(?<!\w)battery\s+life(?!\w)/gi,
  /(?<!\w)(?:lorawan|lora|cellular|4g|5g|lte|nb-?iot|bluetooth|wi-?fi|zigbee|mesh|sigfox|modbus)(?!\w)/gi,
  /(?<!\w)iso\s?\d{3,5}(?:[- ]certified)?(?!\w)/gi,
  /(?<!\w)ip\s?\d{2}(?!\w)/gi,
  /(?<!\w)accurate to\b/gi,
  /(?<!\w)never\s+need(?:s)?\s+(?:recharging|charging|replacing|maintenance)(?!\w)/gi,
  /(?<!\w)works\s+with\s+(?:any|every|all)\b/gi,
  /(?<!\w)(?:rugged|waterproof|weatherproof|durable|industrial[- ]grade|military[- ]grade)(?!\w)/gi,
  /(?<!\w)precis(?:e|ely|ion)(?!\w)/gi,
  /(?<!\w)real[- ]time(?!\w)/gi,
  // How the installation goes: "installs in minutes", "installation takes a single afternoon", "no trenching".
  /(?<!\w)install(?:s|ation)?\b[^.]{0,30}?\b(?:minutes|an afternoon|afternoon|hours|an hour|a day|one day|no trenching)(?!\w)/gi,
  /(?<!\w)(?:no|without)\s+trenching(?!\w)/gi,
  // Who built it and what it says about the team.
  /(?<!\w)built\s+by\s+(?:growers|farmers|engineers|scientists|agronomists)(?!\w)/gi,
  /(?<!\w)(?:tells you what to do|what to do next)(?!\w)/gi,
];
