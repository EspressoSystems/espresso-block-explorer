import { composeStories } from '@storybook/react-vite';
import { render } from '@testing-library/react';
import { assert, beforeEach, describe, expect, it, vi } from 'vitest';
import * as stories from '../__docs__/nitro_batch_display.stories';
import { extractNitroBatch } from '../nitro_batch_display';

const { NitroBatchDisplay } = composeStories(stories);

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

describe('extractNitroBatch', () => {
  beforeEach(() => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    return () => {
      debug.mockRestore();
      error.mockRestore();
    };
  });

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
