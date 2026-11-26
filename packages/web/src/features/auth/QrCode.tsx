import qrcode from 'qrcode-generator';
import { useMemo } from 'react';

const QUIET_ZONE = 4;

/**
 * The QR code is drawn in the browser from the text it is given; nothing is sent anywhere. Always dark on white with a
 * white margin, whatever the theme: scanners need that contrast. The `<title>` is the text alternative.
 */
export function QrCode({ text, label, size = 208 }: { text: string; label: string; size?: number }) {
  const { path, modules } = useMemo(() => {
    const code = qrcode(0, 'M');
    code.addData(text);
    code.make();
    const count = code.getModuleCount();
    const runs: string[] = [];
    for (let row = 0; row < count; row += 1) {
      let column = 0;
      while (column < count) {
        if (!code.isDark(row, column)) {
          column += 1;
          continue;
        }
        let end = column;
        while (end < count && code.isDark(row, end)) end += 1;
        runs.push(`M${column + QUIET_ZONE} ${row + QUIET_ZONE}h${end - column}v1h-${end - column}z`);
        column = end;
      }
    }
    return { path: runs.join(''), modules: count };
  }, [text]);
  const span = modules + QUIET_ZONE * 2;
  return (
    <svg role="img" width={size} height={size} viewBox={`0 0 ${span} ${span}`} shapeRendering="crispEdges" className="qr">
      <title>{label}</title>
      <rect width={span} height={span} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}
