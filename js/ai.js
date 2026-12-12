// Optional: read a receipt with Claude (vision + structured JSON output).
// The API key is the user's own, stored only on this device, and sent only to
// api.anthropic.com.

const SDK_URL = 'https://esm.sh/@anthropic-ai/sdk@1.20.0';

export const CATEGORIES = [
  'Groceries', 'Produce', 'Meat & Fish', 'Dairy & Eggs', 'Bakery', 'Drinks', 'Snacks & Sweets',
  'Frozen', 'Household', 'Personal care', 'Health', 'Baby', 'Pet', 'Restaurant', 'Other',
];

export const MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (most accurate)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (cheapest)' },
];

const RECEIPT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['store', 'date', 'currency', 'total', 'items'],
  properties: {
    store: { type: 'string', description: 'Shop / merchant name' },
    date: { type: ['string', 'null'], description: 'Purchase date as YYYY-MM-DD, or null if not printed' },
    currency: { type: ['string', 'null'], description: 'ISO 4217 code if identifiable, e.g. USD, EUR, TRY' },
    total: { type: ['number', 'null'], description: 'Final amount paid' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['raw', 'name', 'qty', 'unit_price', 'price', 'category'],
        properties: {
          raw: { type: 'string', description: 'Item text exactly as printed' },
          name: { type: 'string', description: 'Clean, readable generic product name incl. size, e.g. "Whole milk 1L"' },
          qty: { type: 'number', description: 'Quantity or weight (kg); 1 if not shown' },
          unit_price: { type: 'number', description: 'Price per unit or per kg' },
          price: { type: 'number', description: 'Line total actually charged, after any line discount' },
          category: { type: 'string', enum: CATEGORIES },
        },
      },
    },
  },
};

const PROMPT = `Read this shopping receipt and extract every purchased line item.
- Expand cryptic abbreviations into a readable product name in the receipt's language ("ORG BNLS CHKN BRST" -> "Organic boneless chicken breast").
- Apply discounts/coupons printed under an item to that item's price.
- Skip subtotal, tax, payment, change and loyalty lines; they are not items.
- Use numbers with a dot as the decimal separator.
If something is unreadable, give your best guess rather than skipping the item.`;

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/**
 * @param {Blob} jpeg resized receipt image (JPEG)
 * @param {{apiKey: string, model: string}} cfg
 */
export async function readReceiptWithClaude(jpeg, { apiKey, model }) {
  const { default: Anthropic } = await import(SDK_URL);
  // Calling from the browser is fine here: the key belongs to the person using
  // this app on their own device. Never ship an app with your own key embedded.
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });

  const params = {
    model,
    max_tokens: 16000,
    output_config: {
      effort: 'low',
      format: { type: 'json_schema', schema: RECEIPT_SCHEMA },
    },
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await blobToBase64(jpeg) } },
          { type: 'text', text: PROMPT },
        ],
      },
    ],
  };

  let response;
  if (model.startsWith('claude-haiku')) {
    response = await client.messages.create(params);
  } else {
    // If a safety classifier wrongly declines, let the API retry on a fallback model.
    response = await client.beta.messages.create({
      ...params,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
  }

  if (response.stop_reason === 'refusal') {
    throw new Error('Claude declined to read this image. Try the on-device OCR instead.');
  }
  if (response.stop_reason === 'max_tokens') {
    throw new Error('The receipt was too long for one request. Try photographing it in two halves.');
  }
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const data = JSON.parse(text);
  return {
    store: data.store || '',
    date: data.date || null,
    currency: data.currency || null,
    total: data.total ?? null,
    items: (data.items || []).map((it) => ({
      raw: it.raw,
      name: it.name || it.raw,
      qty: it.qty || 1,
      unitPrice: it.unit_price,
      price: it.price,
      category: it.category,
    })),
    usage: response.usage,
  };
}

export function describeApiError(err) {
  const status = err?.status;
  if (status === 401) return 'Your API key was rejected. Check it in Settings.';
  if (status === 429) return 'Rate limited by the API. Wait a minute and try again.';
  if (status === 400) return `The API rejected the request: ${err.message}`;
  if (status >= 500) return 'The Claude API is having trouble right now. Try again shortly or use on-device OCR.';
  if (err?.name === 'TypeError' || /fetch/i.test(err?.message || '')) return 'Network error. Are you online?';
  return err?.message || String(err);
}
