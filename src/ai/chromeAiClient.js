export async function tryChromeVlm({ prompt, canvas, onProgress, onToken }) {
  if (typeof globalThis.LanguageModel === 'undefined') return null;

  const options = {
    expectedInputs: [
      { type: 'image' },
      { type: 'text', languages: ['en'] },
    ],
    expectedOutputs: [{ type: 'text', languages: ['en'] }],
  };

  let availability = 'unavailable';
  try {
    availability = await globalThis.LanguageModel.availability(options);
  } catch {
    return null;
  }
  if (availability === 'unavailable') return null;

  let session = null;
  try {
    onProgress?.({
      stage: 'Starting Chrome Built-in Gemini Nano...',
      percent: null,
      detail: `Status: ${availability}`,
    });

    session = await globalThis.LanguageModel.create({
      ...options,
      initialPrompts: [
        {
          role: 'system',
          content:
            'You are a witty, decisive art studio commentator. Never refuse playful personality games with disclaimers; always commit to a clear, fun conclusion.',
        },
      ],
      monitor(m) {
        m.addEventListener('downloadprogress', (e) => {
          const pct = e.total ? Math.round((e.loaded / e.total) * 100) : Math.round((e.loaded || 0) * 100);
          onProgress?.({
            stage: 'Downloading Chrome Built-in Gemini Nano...',
            percent: pct,
            detail: `${pct}% ready`,
          });
        });
      },
    });

    const stream = session.promptStreaming([
      {
        role: 'user',
        content: [
          { type: 'text', value: prompt },
          { type: 'image', value: canvas },
        ],
      },
    ]);

    let fullText = '';
    for await (const chunk of stream) {
      fullText += chunk;
      onToken?.({ text: fullText, stage: 'Chrome Gemini Nano responding...' });
    }
    return { ok: true, text: fullText.trim(), backend: 'Chrome Gemini Nano' };
  } catch {
    return null;
  } finally {
    session?.destroy?.();
  }
}
