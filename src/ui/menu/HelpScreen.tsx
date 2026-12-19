import { useRef } from 'react';
import { useMenuNav } from './useMenuNav';
import { UPGRADES } from '../../gameplay/career/CraneCatalogue';
import { DIFFICULTIES, payStep } from '../../gameplay/difficulty/Difficulty';

export interface HelpScreenProps {
  onBack: () => void;
  /** When true, the back button starts the newly created career instead. */
  tour?: boolean;
  onStartTour?: () => void;
}

/** In-game instructions and an explanation of progression and safety tickets. */
export function HelpScreen({ onBack, tour = false, onStartTour }: HelpScreenProps) {
  const body = useRef<HTMLDivElement>(null);
  useMenuNav(body);
  return (
    <div className="settings help-screen screen-in">
      <div className="settings-head">
        <button className="back-btn" onClick={tour ? onStartTour : onBack}>{tour ? 'Start guided shift ›' : '‹ Back'}</button>
        <h2>{tour ? 'Guided tour' : 'Help & instructions'}</h2>
      </div>
      <div className="settings-body" ref={body}>
        {tour && <p className="tour-intro">You chose a guided tour. Follow these steps during your first shift; you can reopen Help from the main menu at any time.</p>}
        <section>
          <h3>How to play</h3>
          <ol className="help-steps">
            <li><b>Choose a port call and crane.</b> Continue a saved career or start a new one from the main menu.</li>
            <li><b>Lower the spreader.</b> Use the hoist joystick or R/F (Page Up/Page Down) to move it down onto the container roof.</li>
            <li><b>Align and lock.</b> Centre the alignment target, set the spreader length if needed, then use the lock icon or L. Wait for the twistlocks to finish.</li>
            <li><b>Move and place the load.</b> Use the trolley/gantry stick or WASD/arrow keys. The first horizontal axis captures the stick until it returns to neutral.</li>
            <li><b>Land, then unlock.</b> Set the container in a valid transfer lane or stowage position and use the unlock icon or U. Follow the CMS job card and crew signals.</li>
          </ol>
        </section>
        <section>
          <h3>Controls by device</h3>
          <p>PC: WASD or arrow keys move the trolley/gantry, R/F hoist, L/U twistlocks, X emergency stop, H horn, C camera and Esc opens the menu. Gamepads use the left stick for hoist and right stick for horizontal travel.</p>
          <p>Touch: use the two semi-transparent joysticks and the on-screen lock, unlock, horn, lights and menu controls. Key bindings are not modified on touch-only devices.</p>
        </section>
        <section>
          <h3>Upgrades and money</h3>
          <p>All money is shown in USD. Earn pay by moving containers accurately and gently, then open the Workshop from Continue Career. Purchase motors, brakes, hoist, cable, spreader, anti-sway, cab and lighting tiers in order.</p>
          <p>Each crane has its own structural limits. Unsupported or factory-fit tiers are omitted; when every available tier is purchased, the category shows a green FULLY UPGRADED badge.</p>
        </section>
        <section>
          <h3>What each upgrade does</h3>
          <div className="help-upgrades">
            {UPGRADES.map((category) => (
              <div key={category.id}>
                <b>{category.label}</b>
                <p>{category.summary}</p>
                <small>{category.tiers.map((tier) => `${tier.name}: ${tier.description}`).join(' · ')}</small>
              </div>
            ))}
          </div>
        </section>
        <section>
          <h3>Fines and your career record</h3>
          <p>A safety fine appears as a handwritten ticket. Pay it now to clear it without a permanent mark, or ignore it. An ignored fine triples after three days and permanently marks your career record.</p>
          <p>Each permanent mark reduces subsequent positive pay by 2%, up to a 50% reduction. Difficulty also affects pay: each level pays more than the one below it ({DIFFICULTIES.slice(1).map((d) => `${d.label} ${payStep(d.id)}% more than ${DIFFICULTIES[DIFFICULTIES.indexOf(d) - 1].label}`).join(', ')}). Easy and Medium soften the wind on the load and help with swing and alignment; Hard is the crane as built; Professional adds stronger gusts and tighter twistlock cones.</p>
        </section>
        <section>
          <h3>Modes and saves</h3>
          <p>Campaign mode uses the standard career setup. Free to play lets you choose the crane, sway level, weather and ship types. Arcade Rush is a separate score challenge; Physics Sandbox lets you change crane parameters and environment conditions without a career save.</p>
          <p>Continue Career lists every save newest first. Delete asks for confirmation, and deleting the last save returns to the main menu.</p>
        </section>
      </div>
    </div>
  );
}
