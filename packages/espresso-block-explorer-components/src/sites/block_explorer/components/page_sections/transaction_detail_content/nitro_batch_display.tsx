import { default as TableLabeledValue } from '@/block_explorer/components/layout/table_labeled_value/table_labeled_value';
import { default as CopyWalletAddress } from '@/block_explorer/components/text/copy_wallet_address';
import {
  DateTimeText,
  NumberText,
  Text,
  WalletAddressText,
} from '@/components/text';
import { ExplorerTransactionDetailDataContext } from '@/contexts/explorer_api_contexts';
import { uint8ArrayToArrayBufferCodec } from '@/convert/codec/uint8_array';
import { createBufferedDataView, Endianess } from '@/convert/data_view';
import { createRLPDeserializer } from '@/convert/rlp';
import { isNitroIntegrationNamespace } from '@/models/block_explorer/rollup_entry/data';
import {
  decodeNitroL1IncomingMessage,
  L1MessageType,
  NitroL1IncomingMessage,
} from '@/service/abritrum_nitro/l1_incoming_message';
import { default as React } from 'react';
import { HexDumpAndCopyButtons } from './copy_as';

/**
 * NitroMessageWithMetadata represents a Nitro Message with metadata
 * that is stored as part of a batch submitted for Nitro integration projects.
 *
 * This layout is adapted from the Nitro's code base:
 * https://github.com/EspressoSystems/nitro-espresso-integration/blob/828cc2a47358a8aac2a4931fe087f07037351164/arbos/arbostypes/messagewithmeta.go#L17-L20
 */
export class NitroMessageWithMetadata {
  readonly message: NitroL1IncomingMessage;
  readonly delayedMessagesRead: bigint;

  constructor(message: NitroL1IncomingMessage, delayedMessagesRead: bigint) {
    this.message = message;
    this.delayedMessagesRead = delayedMessagesRead;
    Object.freeze(this);
  }
}

/**
 * decodeNitroMessageWithMetadata attempts to decode a Nitro Message with
 * metadata from the provided data.
 *
 * This data is RLP encoded.
 */
export function decodeNitroMessageWithMetadata(
  data: Uint8Array,
): null | NitroMessageWithMetadata {
  const deserializer = createRLPDeserializer(
    createBufferedDataView(new Uint8Array(data).buffer, Endianess.big),
  );

  try {
    const messageWithMetadataRLP = deserializer.deserializeBytes();
    const messageWithMetadataDeserializer = createRLPDeserializer(
      createBufferedDataView(
        new Uint8Array(messageWithMetadataRLP).buffer,
        Endianess.big,
      ),
    );

    const messageData = messageWithMetadataDeserializer.deserializeBytes();
    const delayedMessagesRead =
      messageWithMetadataDeserializer.deserializeUint64();

    const message = decodeNitroL1IncomingMessage(messageData);
    if (message === null) {
      return null;
    }

    return new NitroMessageWithMetadata(message, delayedMessagesRead);
  } catch (err) {
    console.debug('Failed to decode Nitro Message with Metadata', err);
    return null;
  }
}
/**
 * NitroMessageV0 represents an opaque Nitro Message that is stored as part of a
 * batch submitted for Nitro integration projects that are submitted to
 * Espresso.
 */
export class NitroMessageV0 {
  readonly index: bigint;
  readonly length: bigint;
  readonly contents: ArrayBuffer;

  readonly messageWithMetadata: null | NitroMessageWithMetadata;

  constructor(
    index: bigint,
    length: bigint,
    contents: ArrayBuffer,
    messageWithMetadata: null | NitroMessageWithMetadata,
  ) {
    this.index = index;
    this.length = length;
    this.contents = contents;
    this.messageWithMetadata = messageWithMetadata;
    Object.freeze(this);
  }
}

/**
 * NitroBatchV0 represents a Nitro Batch that is submitted to Espresso.
 * It contains a signature and a list of NitroMessages.
 */
export class NitroBatchV0 {
  readonly signature: ArrayBuffer;
  readonly messages: NitroMessageV0[];

  constructor(signature: ArrayBuffer, messages: NitroMessageV0[]) {
    this.signature = signature;
    this.messages = messages;
    Object.freeze(this);
  }
}

/**
 * extractNitroBatch extracts a Nitro Batch from the provided payload.
 */
export function extractNitroBatch(payload: Uint8Array): null | NitroBatchV0 {
  const messages: NitroMessageV0[] = [];

  // Data encoding may change / be modified by different versioning in the
  // future.

  // Data is expected to start with the signature (integers are big-endian):
  //
  // - Signature Length (uint64)
  // - Signature (Signature Length bytes)
  //
  // Afterwards, until the payload is all accounted for, message records:
  //
  // - Message Index (uint64)
  // - Message Length (uint64)
  // - Message Contents (Uint8Array of Message Length bytes)

  // Payloads that don't fit this format return null rather than throw, or
  // return the complete messages read before the data ran out.
  const l = payload.byteLength;
  if (l < 8) {
    return null;
  }

  let i = 0;
  const dv = new DataView(payload.buffer, payload.byteOffset, l);
  const signatureLength = dv.getBigUint64(0, false);
  i += 8;

  // Compared as a bigint, as a uint64 can exceed Number's precision.
  if (signatureLength > BigInt(l - i)) {
    return null;
  }

  const signature = payload.subarray(i, i + Number(signatureLength));
  // Validate the Signature?
  i += signature.byteLength;

  let truncated = false;
  while (i < l) {
    if (l - i < 16) {
      console.error('nitro batch data is malformed, message header is cut off');
      truncated = true;
      break;
    }

    const messageIndex = dv.getBigUint64(i, false);
    i += 8;
    const dataSize = dv.getBigUint64(i, false);
    i += 8;

    if (dataSize > BigInt(l - i)) {
      console.error(
        'nitro batch data is malformed, message size exceeds data length',
        i,
        dataSize,
        l,
      );
      truncated = true;
      break;
    }

    const messageContents = payload.subarray(i, i + Number(dataSize));
    i += Number(dataSize);

    const nitroMessageWithMetadata =
      decodeNitroMessageWithMetadata(messageContents);

    messages.push(
      new NitroMessageV0(
        messageIndex,
        dataSize,
        uint8ArrayToArrayBufferCodec.encode(messageContents),

        nitroMessageWithMetadata,
      ),
    );
  }

  if (truncated && messages.length === 0) {
    return null;
  }

  return new NitroBatchV0(
    uint8ArrayToArrayBufferCodec.encode(signature),
    messages,
  );
}

/**
 * NitroBatchDisplay is a component that displays the Nitro Batch
 * information successfully parsed from data stored within a
 * TransactionDetail.
 */
export const NitroBatchDetectAndDisplay: React.FC = () => {
  const details = React.useContext(ExplorerTransactionDetailDataContext);

  if (!details) {
    return null;
  }

  if (!isNitroIntegrationNamespace(details.namespace)) {
    // Only Display information for Nitro based project namespaces.
    return <></>;
  }

  const nitroBatch = extractNitroBatch(new Uint8Array(details.payload));
  if (!nitroBatch) {
    return <></>;
  }

  return (
    <NitroBatchContext.Provider value={nitroBatch}>
      <TableLabeledValue className="card--padding nitro--section">
        <Text text="Nitro Batch" />
        <NitroBatchDisplay />
      </TableLabeledValue>
    </NitroBatchContext.Provider>
  );
};

/**
 * NitroBatchContext is a React Context that contains the Nitro Batch
 * information.
 */
export const NitroBatchContext = React.createContext<null | NitroBatchV0>(null);

/**
 * NitroBatchDisplay is a component that displays the Nitro Batch detail contained
 * within the NitroBatchContext.
 */
export const NitroBatchDisplay: React.FC = () => {
  const nitroBatch = React.useContext(NitroBatchContext);
  if (!nitroBatch) {
    return <></>;
  }

  return (
    <>
      <TableLabeledValue>
        <Text text="Signature" />
        <HexDumpAndCopyButtons data={nitroBatch.signature} />
      </TableLabeledValue>
      <TableLabeledValue>
        <Text text="Number of Messages" />
        <NumberText number={nitroBatch.messages.length} />
      </TableLabeledValue>
      {nitroBatch.messages.map((message, index) => (
        <NitroMessageContext.Provider value={message} key={index}>
          <NitroMessageIndexContext.Provider value={index}>
            <NitroMessageDisplay key={index} />
          </NitroMessageIndexContext.Provider>
        </NitroMessageContext.Provider>
      ))}
    </>
  );
};

/**
 * NitroMessageContext is a React Context that contains the Nitro Message
 * information.
 */
export const NitroMessageContext = React.createContext<null | NitroMessageV0>(
  null,
);

/**
 * NitroMessageIndexContext is a React Context that contains the index offset of
 * the Nitro Message within the batch.
 */
export const NitroMessageIndexContext = React.createContext<number>(0);

/**
 * NitroMessageDisplay is a component that displays the Nitro Message
 * information successfully parsed from data.
 */

export const NitroMessageDisplay: React.FC = () => {
  const index = React.useContext(NitroMessageIndexContext);
  const message = React.useContext(NitroMessageContext);
  if (!message) {
    return null;
  }

  return (
    <TableLabeledValue>
      <>
        <Text text="Message" />
        <Text text="&nbsp;" />
        <NumberText number={index} />
      </>
      <>
        <TableLabeledValue>
          <Text text="Rollup Block Number" />
          <NumberText number={message.index} />
        </TableLabeledValue>
        <TableLabeledValue>
          <Text text="Length" />
          <NumberText number={message.length} />
        </TableLabeledValue>
        <br />
        <HexDumpAndCopyButtons data={message.contents} />
        <br />
        <NitroMessageWithMetadataDisplay data={message.messageWithMetadata} />
      </>
    </TableLabeledValue>
  );
};

interface KindDisplayProps {
  kind: number;
}

/**
 * KindDisplay is a component that displays the kind of Nitro L1 Incoming
 * Message.
 */
const KindDisplay: React.FC<KindDisplayProps> = ({ kind }) => {
  switch (kind) {
    case L1MessageType.batchForGasEstimation:
      return <Text text="Batch for Gas Estimation" />;

    case L1MessageType.batchPostingReport:
      return <Text text="Batch Posting Report" />;

    case L1MessageType.endOfBlock:
      return <Text text="End of Block" />;

    case L1MessageType.ethDeposit:
      return <Text text="ETH Deposit" />;

    case L1MessageType.initialize:
      return <Text text="Initialize" />;

    case L1MessageType.l2FundedByL1:
      return <Text text="L2 Funded by L1" />;

    case L1MessageType.l2Message:
      return <Text text="L2 Message" />;

    case L1MessageType.rollupEvent:
      return <Text text="Rollup Event" />;

    case L1MessageType.invalid:
      return <Text text="Invalid" />;

    case L1MessageType.submitRetryable:
      return <Text text="Submit Retryable" />;

    default:
      return <Text text={`Unknown Kind (${kind})`} />;
  }
};

// The most seconds a Date can hold: 8.64e15 milliseconds.
const maxDateSeconds = 8_640_000_000_000n;

/**
 * NitroTimestamp shows a header timestamp as a date, or in seconds when it is
 * later than any Date can hold.
 */
const NitroTimestamp: React.FC<{ seconds: bigint }> = ({ seconds }) => {
  if (seconds > maxDateSeconds) {
    return (
      <>
        <NumberText number={seconds} /> <Text text="seconds" />
      </>
    );
  }

  return <DateTimeText date={new Date(Number(seconds) * 1000)} />;
};

export interface NitroMessageWithMetadataDisplayProps {
  data: null | NitroMessageWithMetadata;
}

/**
 * NitroMessageWithMetadataDisplay is a component that displays the Nitro
 * Message with Metadata information successfully parsed from data stored
 * within a TransactionDetail.
 */
export const NitroMessageWithMetadataDisplay: React.FC<
  NitroMessageWithMetadataDisplayProps
> = ({ data }) => {
  if (!data) {
    return <></>;
  }

  return (
    <>
      <br />

      <strong>
        <Text text="Nitro Message with Metadata" />
      </strong>
      <br />

      {/* Header Details */}
      <TableLabeledValue>
        <Text text="Kind" />

        <span title={String(data.message.header.kind)}>
          <KindDisplay kind={data.message.header.kind} />
        </span>
      </TableLabeledValue>

      <TableLabeledValue>
        <Text text="Poster" />
        <CopyWalletAddress value={data.message.header.poster}>
          <WalletAddressText value={data.message.header.poster} />
        </CopyWalletAddress>
      </TableLabeledValue>

      <TableLabeledValue>
        <Text text="L1 Block Number" />
        <NumberText number={data.message.header.blockNumber} />
      </TableLabeledValue>

      <TableLabeledValue>
        <Text text="Timestamp" />
        <NitroTimestamp seconds={data.message.header.timestamp} />
      </TableLabeledValue>

      {/* Delayed Messages */}
      <TableLabeledValue>
        <Text text="Delayed Messages Read" />
        <NumberText number={data.delayedMessagesRead} />
      </TableLabeledValue>

      <br />
      <Text text="L2 Message" />
      <br />
      <br />
      <HexDumpAndCopyButtons data={data.message.l2Msg} />
    </>
  );
};
