import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "../../shared/data-dir";

// HTML → paged A4 PDF with macOS WebKit (html-to-pdf.swift). Compiled on
// first use into the data folder, keyed by the source's hash, the same way
// the lab-PDF reader (extract/lab-pdf/pdf-text.ts) works.

const SOURCE = join(import.meta.dir, "html-to-pdf.swift");

async function ensureBinary(): Promise<string> {
  if (process.platform !== "darwin") throw new Error("PDF export uses macOS WebKit and is only available on macOS.");
  const version = createHash("sha256").update(readFileSync(SOURCE)).digest("hex").slice(0, 12);
  const binDir = join(dataDir(), "bin");
  const binary = join(binDir, `html-to-pdf-${version}`);
  if (existsSync(binary)) return binary;
  mkdirSync(binDir, { recursive: true });
  const proc = Bun.spawn(["swiftc", "-O", SOURCE, "-o", binary], { stdout: "ignore", stderr: "pipe" });
  const stderr = await new Response(proc.stderr).text();
  if ((await proc.exited) !== 0) {
    throw new Error(`Could not compile the PDF maker (needs Xcode Command Line Tools: xcode-select --install). ${stderr.slice(0, 500)}`);
  }
  return binary;
}

export async function htmlToPdf(htmlPath: string, pdfPath: string): Promise<void> {
  const binary = await ensureBinary();
  const proc = Bun.spawn([binary, htmlPath, pdfPath], { stdout: "ignore", stderr: "pipe" });
  const stderr = await new Response(proc.stderr).text();
  if ((await proc.exited) !== 0 || !existsSync(pdfPath)) {
    const reason = stderr.split("\n").find((l) => l.startsWith("html-to-pdf:")) ?? "unknown error";
    throw new Error(`Could not make the PDF: ${reason}`);
  }
}
