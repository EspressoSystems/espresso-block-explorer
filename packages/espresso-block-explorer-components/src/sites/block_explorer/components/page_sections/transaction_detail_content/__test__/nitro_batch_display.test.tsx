import { parseHexString } from '@/convert/hex';
import { composeStories } from '@storybook/react-vite';
import { render, screen } from '@testing-library/react';
import {
  afterAll,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import * as stories from '../__docs__/nitro_batch_display.stories';
import * as nitro from '../nitro_batch_display';

const { NitroBatchDisplay } = composeStories(stories);
const { extractNitroBatch } = nitro;

beforeEach(() => {
  const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  return () => {
    debug.mockRestore();
    error.mockRestore();
  };
});

describe('Nitro Batch Display', () => {
  describe('Smoke Tests', () => {
    it('should render NitroBatchDisplay', () => {
      render(<NitroBatchDisplay />);
    });
  });
});

function encodePayload(...fields: (bigint | Uint8Array)[]): Uint8Array {
  const byteLength = fields.reduce(
    (length, field) =>
      length + (typeof field === 'bigint' ? 8 : field.byteLength),
    0,
  );
  const payload = new Uint8Array(byteLength);
  const view = new DataView(payload.buffer);
  let offset = 0;

  for (const field of fields) {
    if (typeof field === 'bigint') {
      view.setBigUint64(offset, field, false);
      offset += 8;
    } else {
      payload.set(field, offset);
      offset += field.byteLength;
    }
  }

  return payload;
}

function hex(value: string): Uint8Array {
  return new Uint8Array(parseHexString(value));
}

/** rlp prefixes items with a short RLP header: 0x80 for a string, 0xc0 for a list. */
function rlp(base: 0x80 | 0xc0, ...items: Uint8Array[]): Uint8Array {
  const body = encodePayload(...items);
  assert(body.byteLength < 56, 'rlp only writes the short form');
  return encodePayload(Uint8Array.of(base + body.byteLength), body);
}

/**
 * encodeNitroMessage RLP-encodes a message with metadata whose header holds
 * the given timestamp. No byte string is a single byte below 0x80, which the
 * RLP decoder drops (#491).
 */
function encodeNitroMessage(timestamp: bigint): Uint8Array {
  const header = rlp(
    0xc0,
    Uint8Array.of(3), // kind: L2 message
    rlp(0x80, new Uint8Array(20).fill(0xab)), // poster
    rlp(0x80, hex('1234')), // L1 block number
    rlp(0x80, hex(timestamp.toString(16))),
    rlp(0x80), // request ID
    rlp(0x80), // L1 base fee
  );
  const message = rlp(0xc0, header, rlp(0x80, hex('abcd')));
  return rlp(0xc0, message, Uint8Array.of(5));
}

/** renderBatch renders a batch whose only message has the given body. */
function renderBatch(module: typeof nitro, body: Uint8Array) {
  const batch = module.extractNitroBatch(
    encodePayload(0n, 7n, BigInt(body.byteLength), body),
  );
  return render(
    <module.NitroBatchContext.Provider value={batch}>
      <module.NitroBatchDisplay />
    </module.NitroBatchContext.Provider>,
  );
}

describe('extractNitroBatch', () => {
  const signature = new Uint8Array(32).fill(0x42);
  const signatureLength = BigInt(signature.byteLength);
  const firstMessage = {
    index: 17n,
    length: 3n,
    contents: Uint8Array.of(0x11, 0x22, 0x33),
  };
  const secondMessage = {
    index: 18n,
    length: 2n,
    contents: Uint8Array.of(0x44, 0x55),
  };
  const validBatch = encodePayload(
    signatureLength,
    signature,
    firstMessage.index,
    firstMessage.length,
    firstMessage.contents,
    secondMessage.index,
    secondMessage.length,
    secondMessage.contents,
  );
  const partialHeader = encodePayload(
    secondMessage.index,
    secondMessage.length,
  ).subarray(0, 10);

  function expectBatch(
    batch: ReturnType<typeof extractNitroBatch>,
    ...expectedMessages: (typeof firstMessage)[]
  ) {
    assert(batch !== null, 'Expected a decoded Nitro batch');
    expect(new Uint8Array(batch.signature)).toEqual(signature);
    expect(batch.messages).toHaveLength(expectedMessages.length);
    expect(
      batch.messages.map(({ index, length, contents }) => ({
        index,
        length,
        contents: new Uint8Array(contents),
      })),
    ).toEqual(expectedMessages);
  }

  it('returns null when the signature length field is truncated', () => {
    expect(extractNitroBatch(new Uint8Array(5))).toBeNull();
  });

  it('returns null when the declared signature extends past the payload', () => {
    const payload = encodePayload(signatureLength, signature.subarray(0, 12));

    expect(extractNitroBatch(payload)).toBeNull();
  });

  it('returns null when the first message header is truncated', () => {
    const payload = encodePayload(signatureLength, signature, partialHeader);

    expect(extractNitroBatch(payload)).toBeNull();
  });

  it('returns null when the first message body is truncated', () => {
    const payload = encodePayload(
      signatureLength,
      signature,
      firstMessage.index,
      50n,
      new Uint8Array(20).fill(0x11),
    );

    expect(extractNitroBatch(payload)).toBeNull();
  });

  it('keeps the complete message when the next message header is truncated', () => {
    const payload = encodePayload(
      signatureLength,
      signature,
      firstMessage.index,
      firstMessage.length,
      firstMessage.contents,
      partialHeader,
    );

    expectBatch(extractNitroBatch(payload), firstMessage);
  });

  it('keeps the complete message when the next message body is truncated', () => {
    const payload = encodePayload(
      signatureLength,
      signature,
      firstMessage.index,
      firstMessage.length,
      firstMessage.contents,
      secondMessage.index,
      50n,
      new Uint8Array(20).fill(0x44),
    );

    expectBatch(extractNitroBatch(payload), firstMessage);
  });

  it('decodes a batch from a view within a larger buffer', () => {
    const padding = 8;
    const backing = new Uint8Array(validBatch.byteLength + 2 * padding).fill(
      0xff,
    );
    backing.set(validBatch, padding);
    const payload = new Uint8Array(
      backing.buffer,
      padding,
      validBatch.byteLength,
    );

    expectBatch(extractNitroBatch(payload), firstMessage, secondMessage);
  });

  it('decodes a batch with two complete messages', () => {
    expectBatch(extractNitroBatch(validBatch), firstMessage, secondMessage);
  });

  it('decodes a batch that ends immediately after its signature', () => {
    const payload = encodePayload(signatureLength, signature);

    expectBatch(extractNitroBatch(payload));
  });
});

// Production builds turn assert() off, so these tests reload the module that way.
describe('undecodable Nitro messages with production asserts', () => {
  let prod: typeof nitro;
  let prodL1: typeof import('@/service/abritrum_nitro/l1_incoming_message');

  beforeAll(async () => {
    vi.resetModules();
    vi.stubEnv('DEV', false);
    prod = await import('../nitro_batch_display');
    prodL1 = await import('@/service/abritrum_nitro/l1_incoming_message');
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each(['c2c080', 'c4c2c08080'])('decodes message %s as null', (body) => {
    expect(prod.decodeNitroMessageWithMetadata(hex(body))).toBeNull();
  });

  it('decodes a message with an undecodable header as null', () => {
    expect(prodL1.decodeNitroL1IncomingMessage(hex('c080'))).toBeNull();
  });

  it.each(['c2c080', 'c4c2c08080'])(
    'shows message %s without its metadata',
    (body) => {
      renderBatch(prod, hex(body));

      expect(screen.getByText('Rollup Block Number')).toBeInTheDocument();
      expect(
        screen.queryByText('Nitro Message with Metadata'),
      ).not.toBeInTheDocument();
    },
  );
});

describe('Nitro message display', () => {
  it('shows the metadata and date of a well-formed message', () => {
    const { container } = renderBatch(
      nitro,
      encodeNitroMessage(1_700_000_000n),
    );

    expect(screen.getByText('Nitro Message with Metadata')).toBeInTheDocument();
    expect(container.querySelector('time')).toHaveAttribute(
      'datetime',
      '2023-11-14T22:13:20.000Z',
    );
  });

  it('shows the largest timestamp a Date can hold as a date', () => {
    const { container } = renderBatch(
      nitro,
      encodeNitroMessage(8_640_000_000_000n),
    );

    expect(container.querySelector('time')).toHaveAttribute(
      'datetime',
      '+275760-09-13T00:00:00.000Z',
    );
  });

  it.each([
    [8_640_000_000_001n, '8,640,000,000,001 seconds'],
    [2n ** 64n - 1n, '18,446,744,073,709,551,615 seconds'],
  ])('shows the out-of-range timestamp %s in seconds', (timestamp, text) => {
    const { container } = renderBatch(nitro, encodeNitroMessage(timestamp));

    expect(container.querySelector('time')).toBeNull();
    expect(container).toHaveTextContent(text);
  });
});
