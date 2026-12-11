import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const directory = resolve("tests/fixtures/m2");
mkdirSync(directory, { recursive: true });

function pdf(pageCount, withText = false) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const kids = [];
  for (let n = 0; n < pageCount; n++) {
    const pageId = objects.length + 1;
    const streamId = pageId + 1;
    kids.push(`${pageId} 0 R`);
    const content = withText && n === 0
      ? "BT /F1 14 Tf 50 700 Td (Database systems organize records and support safe queries for learning applications.) Tj ET"
      : "";
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${streamId} 0 R >>`);
    objects.push(`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pageCount} >>`;
  let content = "%PDF-1.4\n";
  const offsets = [0];
  for (let n = 0; n < objects.length; n++) {
    offsets.push(Buffer.byteLength(content));
    content += `${n + 1} 0 obj\n${objects[n]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(content);
  content += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) content += `${String(offset).padStart(10, "0")} 00000 n \n`;
  content += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(content);
}

writeFileSync(resolve(directory, "valid-two-pages.pdf"), pdf(2, true));
writeFileSync(resolve(directory, "too-many-pages.pdf"), pdf(151));
writeFileSync(resolve(directory, "not-a-pdf.bin"), Buffer.from("not a PDF"));
writeFileSync(resolve(directory, "broken.pdf"), Buffer.from("%PDF-1.4\nbroken"));
console.log("Created M2 PDF fixtures");
