import { settings } from '@clack/prompts'

type Key = { name?: string; ctrl?: boolean }

// clack treats Esc like Ctrl+C, which exits the process while a spinner is running.
export async function withEscapeIgnored<T>(action: () => Promise<T>): Promise<T> {
    settings.aliases.delete('escape')
    try {
        return await action()
    } finally {
        settings.aliases.set('escape', 'cancel')
    }
}

export function onKey(matches: (key: Key) => boolean, handler: () => void): () => void {
    const listener = (_: unknown, key?: Key): void => {
        if (key && matches(key)) handler()
    }
    process.stdin.on('keypress', listener)
    return () => process.stdin.off('keypress', listener)
}
