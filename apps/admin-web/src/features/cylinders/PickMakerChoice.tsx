import type { CylinderMakerRef } from '@smartfleet/shared-types';
import { useTranslation } from 'react-i18next';
import { ButtonLink } from '../../app/ButtonLink';
import { pickedLabel } from './code';

/**
 * "Which maker?" on Find cylinder (b1208 change 8, cylinders §8.2): one serial is stamped by more than one maker
 * (409 `CYLINDER_PICK_MAKER`). "More than one cylinder has serial 240225." with one button per maker ("Fast Gas
 * (FAS)"), each opening that cylinder by its label ("FAS 240225"). The makers' names only: never another shop's data.
 */
export function PickMakerChoice({ serial, makers }: { serial: string; makers: readonly CylinderMakerRef[] }) {
  const { t } = useTranslation('cylinders');
  return (
    <section className="sf-cylinders__card" aria-labelledby="cylinder-pick-maker">
      <h2 id="cylinder-pick-maker" className="sf-cylinders__heading">
        {t('pick.title')}
      </h2>
      <p>{t('pick.body', { serial })}</p>
      <div className="sf-cylinders__actions sf-cylinders__actions--start">
        {makers.map((maker) => (
          <ButtonLink key={maker.id} to="/cylinders/find/$number" params={{ number: pickedLabel(maker, serial) }}>
            {t('pick.choice', { name: maker.name, shortName: maker.shortName })}
          </ButtonLink>
        ))}
      </div>
    </section>
  );
}
