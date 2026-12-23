const LOGO = [
    '██████╗ ██████╗  ██████╗██╗     ██╗',
    '██╔══██╗██╔══██╗██╔════╝██║     ██║',
    '██║  ██║██████╔╝██║     ██║     ██║',
    '██║  ██║██╔══██╗██║     ██║     ██║',
    '██████╔╝██████╔╝╚██████╗███████╗██║',
    '╚═════╝ ╚═════╝  ╚═════╝╚══════╝╚═╝',
]
const GLYPHS = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂ0123456789<>*+=:'
const PADDING = 4
const WIDTH = LOGO[0]!.length + PADDING * 2
const TAIL = 5
const MAX_DELAY = 12
const FRAME_MS = 45

export const BANNER_FRAMES = MAX_DELAY + LOGO.length + TAIL

const RESET = '\x1b[0m'
const HEAD = '\x1b[1;38;5;231m'
const TRAIL = ['\x1b[38;5;120m', '\x1b[38;5;40m', '\x1b[38;5;28m', '\x1b[38;5;22m']
const LOGO_SHADES = [157, 120, 83, 46, 40, 34].map((shade) => `\x1b[1;38;5;${shade}m`)

function randomGlyph(): string {
    return GLYPHS[Math.floor(Math.random() * GLYPHS.length)]!
}

function randomDelays(): number[] {
    return Array.from({ length: WIDTH }, () => Math.floor(Math.random() * MAX_DELAY))
}

// Each column is a falling drop; the logo appears where the drop has already passed.
export function renderBannerFrame(frame: number, delays: number[]): string {
    return LOGO.map((line, row) => {
        const logoRow = line.padStart(line.length + PADDING).padEnd(WIDTH)
        return [...logoRow]
            .map((char, column) => {
                const age = frame - delays[column]! - row
                if (age < 0) return ' '
                if (age === 0) return `${HEAD}${randomGlyph()}${RESET}`
                if (age < TAIL) return `${TRAIL[age - 1]}${randomGlyph()}${RESET}`
                return char === ' ' ? ' ' : `${LOGO_SHADES[row]}${char}${RESET}`
            })
            .join('')
    }).join('\n')
}

export async function showBanner(): Promise<boolean> {
    const { stdin, stdout } = process
    if (!stdout.isTTY || !stdin.isTTY || stdout.columns < WIDTH) return false

    if (process.env.NO_COLOR) {
        stdout.write(`\n${LOGO.map((line) => ' '.repeat(PADDING) + line).join('\n')}\n\n`)
        return true
    }

    let skipped = false
    const onInput = (data: Buffer): void => {
        if (data.includes(3)) {
            stdout.write('\x1b[?25h\n')
            process.exit(130)
        }
        skipped = true
    }

    const delays = randomDelays()
    stdin.setRawMode(true)
    stdin.on('data', onInput)
    stdin.resume()
    stdout.write('\x1b[?25l\n')

    for (let frame = 0; frame < BANNER_FRAMES && !skipped; frame++) {
        stdout.write(`${renderBannerFrame(frame, delays)}\n\x1b[${LOGO.length}A`)
        await Bun.sleep(FRAME_MS)
    }

    stdout.write(`${renderBannerFrame(BANNER_FRAMES, delays)}\n\n\x1b[?25h`)
    stdin.off('data', onInput)
    stdin.pause()
    stdin.setRawMode(false)
    return true
}
