// Round-trip fixtures for R-22 (TS-22). Shared source for the Python SDK's round-trip test (TS-34).
// Invented data only. Offsets are Unicode code points, as on the wire.
// Only `astral-nfd` is NFD: its accents are `e`/`E` + U+0301, built from ASCII-only source below.
// Every other fixture is NFC (precomposed letters).

const ACUTE = String.fromCharCode(0x0301);

export interface WireDetection {
  text: string;
  type: string;
  start: number;
  end: number;
  entity_id: string;
}

export interface WirePlaceholder {
  placeholder: string;
  entity_id: string;
  type: string;
  text: string;
}

export interface WireDetectBody {
  request_id: string;
  model: string;
  detections: WireDetection[];
  usage: { characters: number; cost_eur: string };
  placeholder_text: string;
  placeholders: WirePlaceholder[];
}

export interface RoundTripCase {
  name: string;
  /** The original text sent to the API. */
  text: string;
  /** Sent as the request's exclude when set. */
  exclude?: readonly string[];
  /** The full 200 body in wire (snake_case) form. */
  wire: WireDetectBody;
}

const NAMES = [
  "Ann Lee",
  "Bob Ray",
  "Cy Ho",
  "Di Fox",
  "Ed Kim",
  "Flo Ng",
  "Gus Orr",
  "Hal Poe",
  "Ivy Qu",
  "Jo Roe",
  "Kai Su",
];
const NAME_SPANS: Array<[number, number]> = [
  [11, 18],
  [20, 27],
  [29, 34],
  [36, 42],
  [44, 50],
  [52, 58],
  [60, 67],
  [69, 76],
  [78, 84],
  [86, 92],
  [94, 100],
];

const joseSilvaNfd = `Jose${ACUTE} Silva`;
const evoraNfd = `E${ACUTE}vora`;

export const ROUND_TRIP_CASES: readonly RoundTripCase[] = [
  {
    name: "pt-contacts",
    text: "Olá, sou a Maria Santos (maria.santos@example.com), ligue 900 000 001 em Lisboa.",
    wire: {
      request_id: "req_rt_pt-contacts",
      model: "protect-v1",
      detections: [
        { text: "Maria Santos", type: "person.name", start: 11, end: 23, entity_id: "person.name#1" },
        { text: "maria.santos@example.com", type: "contact.email", start: 25, end: 49, entity_id: "contact.email#1" },
        { text: "900 000 001", type: "contact.phone", start: 58, end: 69, entity_id: "contact.phone#1" },
        { text: "Lisboa", type: "location.city", start: 73, end: 79, entity_id: "location.city#1" },
      ],
      usage: { characters: 80, cost_eur: "0.00008000" },
      placeholder_text: "Olá, sou a [PESSOA_1] ([CONTACTO_EMAIL_1]), ligue [CONTACTO_TELEFONE_1] em [CIDADE_1].",
      placeholders: [
        { placeholder: "[PESSOA_1]", entity_id: "person.name#1", type: "person.name", text: "Maria Santos" },
        { placeholder: "[CONTACTO_EMAIL_1]", entity_id: "contact.email#1", type: "contact.email", text: "maria.santos@example.com" },
        { placeholder: "[CONTACTO_TELEFONE_1]", entity_id: "contact.phone#1", type: "contact.phone", text: "900 000 001" },
        { placeholder: "[CIDADE_1]", entity_id: "location.city#1", type: "location.city", text: "Lisboa" },
      ],
    },
  },
  {
    name: "astral-nfd",
    text: `👋🏽 ${joseSilvaNfd} mora em ${evoraNfd} 🇵🇹 📞 +351 900 000 002`,
    wire: {
      request_id: "req_rt_astral-nfd",
      model: "protect-v1",
      detections: [
        { text: joseSilvaNfd, type: "person.name", start: 3, end: 14, entity_id: "person.name#1" },
        { text: evoraNfd, type: "location.city", start: 23, end: 29, entity_id: "location.city#1" },
        { text: "+351 900 000 002", type: "contact.phone", start: 35, end: 51, entity_id: "contact.phone#1" },
      ],
      usage: { characters: 51, cost_eur: "0.00005100" },
      placeholder_text: "👋🏽 [PESSOA_1] mora em [CIDADE_1] 🇵🇹 📞 [CONTACTO_TELEFONE_1]",
      placeholders: [
        { placeholder: "[PESSOA_1]", entity_id: "person.name#1", type: "person.name", text: joseSilvaNfd },
        { placeholder: "[CIDADE_1]", entity_id: "location.city#1", type: "location.city", text: evoraNfd },
        { placeholder: "[CONTACTO_TELEFONE_1]", entity_id: "contact.phone#1", type: "contact.phone", text: "+351 900 000 002" },
      ],
    },
  },
  {
    name: "edges",
    text: "Ana Reis<ana@example.org> [draft] [TODO_1] Rua das Flores 12",
    wire: {
      request_id: "req_rt_edges",
      model: "protect-v1",
      detections: [
        { text: "Ana Reis", type: "person.name", start: 0, end: 8, entity_id: "person.name#1" },
        { text: "ana@example.org", type: "contact.email", start: 9, end: 24, entity_id: "contact.email#1" },
        { text: "Rua das Flores 12", type: "location.address", start: 43, end: 60, entity_id: "location.address#1" },
      ],
      usage: { characters: 60, cost_eur: "0.00006000" },
      placeholder_text: "[PERSON_1]<[EMAIL_1]> [draft] [TODO_1] [ADDRESS_1]",
      placeholders: [
        { placeholder: "[PERSON_1]", entity_id: "person.name#1", type: "person.name", text: "Ana Reis" },
        { placeholder: "[EMAIL_1]", entity_id: "contact.email#1", type: "contact.email", text: "ana@example.org" },
        { placeholder: "[ADDRESS_1]", entity_id: "location.address#1", type: "location.address", text: "Rua das Flores 12" },
      ],
    },
  },
  {
    name: "eleven-people",
    text: "Attendees: Ann Lee, Bob Ray, Cy Ho, Di Fox, Ed Kim, Flo Ng, Gus Orr, Hal Poe, Ivy Qu, Jo Roe, Kai Su.",
    wire: {
      request_id: "req_rt_eleven-people",
      model: "protect-v1",
      detections: NAMES.map((text, i) => ({
        text,
        type: "person.name",
        start: NAME_SPANS[i]![0],
        end: NAME_SPANS[i]![1],
        entity_id: `person.name#${i + 1}`,
      })),
      usage: { characters: 101, cost_eur: "0.00010100" },
      placeholder_text:
        "Attendees: [PERSON_1], [PERSON_2], [PERSON_3], [PERSON_4], [PERSON_5], [PERSON_6], [PERSON_7], [PERSON_8], [PERSON_9], [PERSON_10], [PERSON_11].",
      placeholders: NAMES.map((text, i) => ({
        placeholder: `[PERSON_${i + 1}]`,
        entity_id: `person.name#${i + 1}`,
        type: "person.name",
        text,
      })),
    },
  },
  {
    name: "dollar",
    text: "Password a$&b$1 for US$1 plan",
    wire: {
      request_id: "req_rt_dollar",
      model: "protect-v1",
      detections: [
        { text: "a$&b$1", type: "authentication.password", start: 9, end: 15, entity_id: "authentication.password#1" },
      ],
      usage: { characters: 29, cost_eur: "0.00002900" },
      placeholder_text: "Password [PASSWORD_1] for US$1 plan",
      placeholders: [
        { placeholder: "[PASSWORD_1]", entity_id: "authentication.password#1", type: "authentication.password", text: "a$&b$1" },
      ],
    },
  },
  {
    name: "exclude",
    text: " Rui Costa, rui@example.net\n",
    exclude: ["contact.email"],
    wire: {
      request_id: "req_rt_exclude",
      model: "protect-v1",
      detections: [{ text: "Rui Costa", type: "person.name", start: 1, end: 10, entity_id: "person.name#1" }],
      usage: { characters: 28, cost_eur: "0.00002800" },
      placeholder_text: " [PERSON_1], rui@example.net\n",
      placeholders: [{ placeholder: "[PERSON_1]", entity_id: "person.name#1", type: "person.name", text: "Rui Costa" }],
    },
  },
  {
    name: "none",
    text: "Bom dia a todos.",
    wire: {
      request_id: "req_rt_none",
      model: "protect-v1",
      detections: [],
      usage: { characters: 16, cost_eur: "0.00001600" },
      placeholder_text: "Bom dia a todos.",
      placeholders: [],
    },
  },
];

/** SB-12's documented limitation: two mentions of one entity come back as the first mention's text. */
export const REPEATED_MENTION_CASE: RoundTripCase & { restored: string } = {
  name: "repeated-mention",
  text: "José Silva ligou. José volta amanhã.",
  restored: "José Silva ligou. José Silva volta amanhã.",
  wire: {
    request_id: "req_rt_repeated-mention",
    model: "protect-v1",
    detections: [
      { text: "José Silva", type: "person.name", start: 0, end: 10, entity_id: "person.name#1" },
      { text: "José", type: "person.name", start: 18, end: 22, entity_id: "person.name#1" },
    ],
    usage: { characters: 36, cost_eur: "0.00003600" },
    placeholder_text: "[PESSOA_1] ligou. [PESSOA_1] volta amanhã.",
    placeholders: [{ placeholder: "[PESSOA_1]", entity_id: "person.name#1", type: "person.name", text: "José Silva" }],
  },
};
