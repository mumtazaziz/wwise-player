import { useAtomValue } from "@effect/atom-react";
import type { Range } from "../player/ranges.ts";
import { progressAtom } from "../state.ts";
import type { PacketSound } from "../wwise/sound.ts";
import { formatNumber } from "./format.ts";

/** Shows which parts have been remuxed, and which of those are in the source buffer now. */
export function BufferStrip({ file, sound }: { file: Blob; sound: PacketSound }) {
  const { position, buffered, remuxed } = useAtomValue(progressAtom(file));
  const { starts, count, end } = sound.packets;
  const remuxedCount = remuxed.reduce((sum, [start, end]) => sum + end - start, 0);
  return (
    <div>
      <div aria-hidden className="relative h-3 overflow-hidden rounded-xs bg-line">
        {remuxed.map(([from, to]) => (
          <Segment
            key={from}
            range={[starts[from] / end, (to < count ? starts[to] : end) / end]}
            className="bg-remuxed"
          />
        ))}
        {buffered.map(([from, to]) => (
          <Segment
            key={from}
            range={[from / sound.duration, to / sound.duration]}
            className="bg-accent"
          />
        ))}
        <div
          className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-text"
          style={{ left: `${(position / sound.duration) * 100}%` }}
        />
      </div>
      <div className="mt-2 flex flex-wrap gap-x-5 text-sm text-quiet">
        <p className="mr-auto tabular-nums">
          {formatNumber(remuxedCount)} of {formatNumber(count)} packets remuxed so far
        </p>
        <LegendItem className="bg-accent">In the buffer</LegendItem>
        <LegendItem className="bg-remuxed">No longer in the buffer</LegendItem>
      </div>
    </div>
  );
}

/** @param range As parts of the whole sound */
function Segment({ range: [start, end], className }: { range: Range; className: string }) {
  return (
    <div
      className={`absolute inset-y-0 ${className}`}
      style={{ left: `${start * 100}%`, width: `${(end - start) * 100}%` }}
    />
  );
}

function LegendItem({ className, children }: { className: string; children: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={`size-3 rounded-xs ${className}`} />
      {children}
    </span>
  );
}
