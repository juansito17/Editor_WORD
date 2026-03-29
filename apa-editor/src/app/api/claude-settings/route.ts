import fs from 'fs';
import os from 'os';
import path from 'path';

const SETTINGS_PATH = path.join(os.homedir(), '.claude', 'settings.json');

export async function GET() {
    try {
        const raw = fs.readFileSync(SETTINGS_PATH, 'utf8');
        const settings = JSON.parse(raw);
        return Response.json({ effortLevel: settings.effortLevel ?? 'medium' });
    } catch {
        return Response.json({ effortLevel: 'low' });
    }
}

export async function POST(req: Request) {
    const { effortLevel } = await req.json();
    const valid = ['low', 'medium', 'high'];
    if (!valid.includes(effortLevel)) {
        return Response.json({ error: 'Invalid effortLevel' }, { status: 400 });
    }
    try {
        let settings: Record<string, unknown> = {};
        try {
            settings = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8'));
        } catch { /* archivo puede no existir aún */ }
        settings.effortLevel = effortLevel;
        fs.mkdirSync(path.dirname(SETTINGS_PATH), { recursive: true });
        fs.writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2));
        return Response.json({ ok: true });
    } catch (err) {
        return Response.json({ error: String(err) }, { status: 500 });
    }
}
