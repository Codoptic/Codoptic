import { describe, expect, it } from 'vitest';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolExecutor } from '../toolExecutor';

const picture = { mediaType: 'image/png', data: 'iVBORw0KGgo=' };
const loopWith = () => new CodeAgentLoop(new ToolExecutor());

describe('a person’s pictures in the run thread', () => {
  it('attaches them to the prompt and keeps them out of the saved thread', () => {
    const loop = loopWith();
    loop.seed('system', 'Fix the chart');
    loop.attachUserImages([picture]);
    expect(loop.messages[1]?.images).toEqual([picture]);

    const saved = loop.exportThread();
    expect(saved[1]?.images).toBeUndefined();
    expect(saved[1]?.content).toContain('1 picture from this message was removed');
    expect(JSON.stringify(saved)).not.toContain(picture.data);
    // Saving copies: the live thread still holds the picture for the model.
    expect(loop.messages[1]?.images).toEqual([picture]);
  });

  it('attaches nothing when there are no pictures', () => {
    const loop = loopWith();
    loop.seed('system', 'Plain prompt');
    loop.attachUserImages([]);
    expect(loop.messages[1]?.images).toBeUndefined();
  });

  it('drops an older person’s pictures from the live thread, keeping the newest', () => {
    const loop = loopWith();
    loop.seed('system', 'first');
    loop.attachUserImages([picture]);
    loop.appendUserMessage('second, no picture');
    (loop as unknown as { keepLatestImages(limit: number): void }).keepLatestImages(3);
    expect(loop.messages[1]?.images).toBeUndefined();
    expect(loop.messages[1]?.content).toContain('1 picture from this message was removed');
  });

  it('keeps the newest person’s pictures even when a harness note follows them', () => {
    const loop = loopWith();
    loop.seed('system', 'prompt with picture');
    loop.attachUserImages([picture]);
    loop.messages.push({ role: 'user', harness: 'note', content: 'a note from the harness' });
    (loop as unknown as { keepLatestImages(limit: number): void }).keepLatestImages(3);
    expect(loop.messages[1]?.images).toEqual([picture]);
  });
});
