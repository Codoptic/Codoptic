import { describe, expect, it } from 'vitest';
import { turnReply } from '../reply';

const none = { made: [], changed: [], samples: [] };

describe('the reply says only what was saved and always names the samples that exist', () => {
  it('drops a sentence cut off mid-stream', () => {
    const r = turnReply({ ...none, text: 'The deck has five slides. The price slide has a pri', broken: true, saved: false });
    expect(r).toContain('The deck has five slides.');
    expect(r).not.toContain('pri');
  });

  it('does not say a board is done when nothing was saved', () => {
    const r = turnReply({ ...none, text: 'All done. The poster is saved and ready. Nothing else to do.', saved: false });
    expect(r).not.toMatch(/\b(done|saved|ready)\b/i);
  });

  it('always adds the code-written samples line, even when the model wrote its own check line', () => {
    const r = turnReply({ made: ['Team'], changed: [], samples: [], text: 'Made the team slide. Check these: none.', invented: 'Samples to replace: Team: Sam Chen, CEO.', saved: true });
    expect(r).toContain('Samples to replace: Team: Sam Chen, CEO.');
    expect(r).not.toContain('Check these: none');
  });

  it('adds the samples line after a stopped turn that kept its saved boards', () => {
    const r = turnReply({ made: ['Phone'], changed: [], samples: [], text: 'I was making the phone screens', broken: true, saved: true, invented: 'Samples to replace: Phone: $3.50, 14:25.' });
    expect(r).toContain('Samples to replace: Phone: $3.50, 14:25.');
  });

  it('says plainly when the attached picture was not read', () => {
    const r = turnReply({ ...none, text: 'Made the poster.', made: ['Poster'], saved: true, pictureNote: 'The attached picture was not read, so no colours were taken from it.' });
    expect(r).toContain('The attached picture was not read, so no colours were taken from it.');
  });
});
