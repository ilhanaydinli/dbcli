import { describe, expect, it } from 'bun:test'

import { BANNER_FRAMES, renderBannerFrame } from '@/cli/banner'

const delays = Array.from({ length: 80 }, (_, i) => i % 12)
// eslint-disable-next-line no-control-regex
const stripColors = (text: string): string => text.replace(/\x1b\[[\d;]*m/g, '')

describe('renderBannerFrame', () => {
    it('should end with the plain logo', () => {
        const last = stripColors(renderBannerFrame(BANNER_FRAMES, delays))
        expect(last).toMatch(/^[ █╗╔╝╚═║\n]+$/)
        expect(last).toContain('██████╗ ██████╗  ██████╗██╗     ██╗')
    })

    it('should keep every frame the same size', () => {
        const sizes = new Set<string>()
        for (let frame = 0; frame <= BANNER_FRAMES; frame++) {
            const lines = stripColors(renderBannerFrame(frame, delays)).split('\n')
            sizes.add(lines.map((line) => line.length).join())
        }
        expect(sizes.size).toBe(1)
    })
})
