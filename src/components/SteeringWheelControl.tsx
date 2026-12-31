import { useCallback, useEffect, useRef, useState } from 'react';

interface SteeringWheelControlProps {
  onSteer: (axis: number | null) => void;
}

const MAX_ANGLE_DEG = 135;

/**
 * Interactive rotating 3-spoke steering wheel control.
 * Counter-clockwise drag (left) outputs +steerAxis; clockwise drag (right) outputs -steerAxis.
 */
export function SteeringWheelControl({ onSteer }: SteeringWheelControlProps) {
  const wheelRef = useRef<HTMLDivElement | null>(null);
  const activePointerId = useRef<number | null>(null);
  const lastAngleRef = useRef<number>(0);
  const accumulatedDegRef = useRef<number>(0);
  const [angleDeg, setAngleDeg] = useState(0);
  const [dragging, setDragging] = useState(false);

  const getPointerAngleDeg = (clientX: number, clientY: number): number => {
    const el = wheelRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    return (Math.atan2(clientY - cy, clientX - cx) * 180) / Math.PI;
  };

  const onSteerRef = useRef(onSteer);
  onSteerRef.current = onSteer;

  const resetWheel = useCallback(() => {
    activePointerId.current = null;
    accumulatedDegRef.current = 0;
    setAngleDeg(0);
    setDragging(false);
    onSteerRef.current(null);
  }, []);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.hidden) resetWheel();
    };
    window.addEventListener('blur', resetWheel);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('blur', resetWheel);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [resetWheel]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerId.current !== null) return;
    activePointerId.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if Android WebView rejects capture
    }
    lastAngleRef.current = getPointerAngleDeg(e.clientX, e.clientY);
    setDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerId.current !== e.pointerId) return;
    const cur = getPointerAngleDeg(e.clientX, e.clientY);
    let delta = cur - lastAngleRef.current;
    // Wrap shortest angular delta across -180 / +180 seam
    if (delta > 180) delta -= 360;
    if (delta < -180) delta += 360;
    lastAngleRef.current = cur;

    const next = Math.max(-MAX_ANGLE_DEG, Math.min(MAX_ANGLE_DEG, accumulatedDegRef.current + delta));
    accumulatedDegRef.current = next;
    setAngleDeg(next);
    // In physics.ts: +1 steers LEFT (counter-clockwise negative angle), -1 steers RIGHT
    onSteer(-next / MAX_ANGLE_DEG);
  };

  const releaseWheel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerId.current !== e.pointerId) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if capture already lost
    }
    resetWheel();
  };

  return (
    <div
      ref={wheelRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={releaseWheel}
      onPointerCancel={releaseWheel}
      onLostPointerCapture={releaseWheel}
      onContextMenu={(e) => e.preventDefault()}
      role="slider"
      aria-label="الدركسون"
      aria-valuemin={-100}
      aria-valuemax={100}
      aria-valuenow={Math.round((angleDeg / MAX_ANGLE_DEG) * 100)}
      style={{
        transform: `rotate(${angleDeg.toFixed(1)}deg)`,
        transition: dragging ? 'none' : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
        touchAction: 'none',
      }}
      className="flex h-[132px] w-[132px] sm:h-[144px] sm:w-[144px] select-none items-center justify-center rounded-full cursor-grab active:cursor-grabbing"
    >
      <svg viewBox="0 0 160 160" className="h-full w-full drop-shadow-[0_6px_14px_rgba(0,0,0,0.65)]">
        {/* Outer translucent grip ring backdrop */}
        <circle cx="80" cy="80" r="74" fill="rgba(18,15,12,0.52)" />
        {/* Steering wheel leather rim */}
        <circle
          cx="80"
          cy="80"
          r="64"
          fill="none"
          stroke="#272420"
          strokeWidth="16"
        />
        <circle
          cx="80"
          cy="80"
          r="64"
          fill="none"
          stroke="rgba(235,213,180,0.28)"
          strokeWidth="2"
        />
        {/* Amber top-center centering marker */}
        <rect x="75" y="10" width="10" height="12" rx="3" fill="#d9822b" />
        {/* Classic 3-spoke FJ60 geometry */}
        <path d="M22,74 L68,76 L68,88 L22,86 Z" fill="#2f2b27" stroke="#524a42" strokeWidth="1.5" />
        <path d="M138,74 L92,76 L92,88 L138,86 Z" fill="#2f2b27" stroke="#524a42" strokeWidth="1.5" />
        <path d="M72,92 L88,92 L86,142 L74,142 Z" fill="#2f2b27" stroke="#524a42" strokeWidth="1.5" />
        {/* Center horn pad */}
        <circle cx="80" cy="80" r="22" fill="#1b1815" stroke="#d9822b" strokeWidth="2.2" />
        <rect x="69" y="75" width="22" height="10" rx="3" fill="rgba(217,130,43,0.22)" />
        <circle cx="80" cy="80" r="3.5" fill="#e7c99b" />
      </svg>
    </div>
  );
}
