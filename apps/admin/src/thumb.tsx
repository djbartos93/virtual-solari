import type { BoardFace, Frame } from '@solari/core';
import { BoardConnection, FlapBoard } from '@solari/flap';
import { useEffect, useRef } from 'preact/hooks';
import { getToken } from './api.ts';

/** A still picture of a board that keeps up with it. */
export function LiveThumb({ id }: { id: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const flap = new FlapBoard(ref.current!, { renderer: 'canvas2d', still: true });
    const connection = new BoardConnection(
      id,
      { board: (face) => void flap.setFace(face), frame: (frame) => flap.setFrame(frame) },
      { token: getToken(), name: 'Management' },
    );
    return () => {
      connection.close();
      flap.dispose();
    };
  }, [id]);
  return <div class="shot" ref={ref} />;
}

export function StillThumb({ face, frame }: { face: BoardFace; frame: Frame | undefined }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const flap = new FlapBoard(ref.current!, { renderer: 'canvas2d', still: true });
    void flap.setFace(face).then(() => frame && flap.setFrame(frame));
    return () => flap.dispose();
  }, [face, frame]);
  return <div class="shot" ref={ref} />;
}
