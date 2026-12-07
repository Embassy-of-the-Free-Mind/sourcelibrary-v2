import { NextRequest, NextResponse } from "next/server";
import { readFile, writeFile } from "fs/promises";
import { existsSync } from "fs";
import path from "path";

const INPUT_FILE = path.join(process.cwd(), "input.json");

// A local development tool that keeps notes in ./input.json. It does not
// exist in production.
function notInProduction(): NextResponse | null {
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return null;
}

export async function GET() {
  const off = notInProduction();
  if (off) return off;

  try {
    if (!existsSync(INPUT_FILE)) {
      return NextResponse.json([]);
    }
    const data = await readFile(INPUT_FILE, "utf-8");
    return NextResponse.json(JSON.parse(data));
  } catch (e) {
    return NextResponse.json([]);
  }
}

export async function POST(request: NextRequest) {
  const off = notInProduction();
  if (off) return off;

  try {
    const item = await request.json();

    let input: unknown[] = [];
    if (existsSync(INPUT_FILE)) {
      const data = await readFile(INPUT_FILE, "utf-8");
      input = JSON.parse(data);
    }

    input.push(item);

    await writeFile(INPUT_FILE, JSON.stringify(input, null, 2));

    return NextResponse.json({ success: true, count: input.length });
  } catch (e) {
    console.error("Failed to save input:", e);
    return NextResponse.json({ error: "Failed to save" }, { status: 500 });
  }
}

export async function DELETE() {
  const off = notInProduction();
  if (off) return off;

  try {
    await writeFile(INPUT_FILE, "[]");
    return NextResponse.json({ success: true });
  } catch (e) {
    return NextResponse.json({ error: "Failed to clear" }, { status: 500 });
  }
}
