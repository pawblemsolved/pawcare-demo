// PDF predefined Traditional Chinese and Latin fonts. CJK runs use UTF-16BE.
const ascii = char => /^[\x20-\x7e]$/.test(char);
function wrap(line) {
  const rows=[''];
  let width=0;
  for (const char of line.replace(/[^\u0020-\u007e\u2000-\u206f\u3000-\u9fff\uff00-\uffef]/gu,'?')) {
    const size=ascii(char)?0.6:1;
    if (width+size>37) { rows.push(''); width=0; }
    rows[rows.length-1]+=char;
    width+=size;
  }
  return rows;
}
function textLine(text,x,y,size=13) {
  const runs=text.match(/[\x20-\x7e]+|[^\x20-\x7e]+/g) || [];
  return 'BT '+x+' '+y+' Td '+runs.map(run=>{
    const latin=ascii(run[0]);
    const encoded=latin?[...run].map(c=>c.charCodeAt(0).toString(16).padStart(2,'0')):
      [...run].map(c=>c.charCodeAt(0).toString(16).padStart(4,'0'));
    return (latin?'/F2 ':'/F1 ')+size+' Tf <'+encoded.join('')+'> Tj';
  }).join(' ')+' ET\n';
}
export function makePdf(message) {
  const [title,...body]=message.split('\n');
  const lines=body.flatMap(wrap);
  const chunks=Array.from({length:Math.max(1,Math.ceil(lines.length/34))},(_,i) => lines.slice(i*34,(i+1)*34));
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count '+chunks.length+' /Kids ['+chunks.map((_,i) => (7+i*2)+' 0 R').join(' ')+'] >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /MSung-Light /Encoding /UniCNS-UCS2-H /DescendantFonts [4 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /MSung-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (CNS1) /Supplement 4 >> /FontDescriptor 5 0 R /DW 1000 >>',
    '<< /Type /FontDescriptor /FontName /MSung-Light /Flags 6 /FontBBox [-160 -250 1020 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 720 /StemV 80 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>'
  ];
  for (const [i, page] of chunks.entries()) {
    const content='0.19 0.27 0.23 rg\n'+textLine(title,48,785,17)+
      '0.34 0.47 0.42 RG 1.5 w 48 765 m 547 765 l S\n'+
      page.map((line,index)=>textLine(line,48,735-index*20)).join('')+
      textLine('PAWCARE  |  '+(i+1)+' / '+chunks.length,48,42,10);
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 6 0 R >> >> /Contents '+(8+i*2)+' 0 R >>',
      '<< /Length '+content.length+' >>\nstream\n'+content+'endstream');
  }
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object,i) => {
    const start = pdf.length;
    pdf += (i+1)+' 0 obj\n'+object+'\nendobj\n';
    return start;
  });
  const xref = pdf.length;
  pdf += 'xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+offsets.map(n => String(n).padStart(10,'0')+' 00000 n \n').join('');
  pdf += 'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
  return new TextEncoder().encode(pdf);
}
