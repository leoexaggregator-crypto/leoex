import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../../auth';
import { BranchMap } from '../../components/BranchMap';
import { Page } from '../../components/Shell';
import { ZoneMap } from './ZoneMap';

/**
 * The delivery network as geography.
 *
 * Its own screen rather than a panel on the seller list: the list answers "who
 * is signed up", the map answers "where can we collect from", and putting the
 * second above the first made the page people use every day scroll.
 *
 * The second tab is the zone map opened on its Seller cities view, so the
 * towns that have a merchant branch, and the ones that do not, sit next to
 * the zone each town delivers under.
 */
export function DeliveryMap() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const showZones = can('report.view');
  const tab = showZones && params.get('view') === 'zones' ? 'zones' : 'pins';
  const setTab = (t: 'pins' | 'zones') => setParams(t === 'zones' ? { view: 'zones' } : {}, { replace: true });

  return (
    <Page
      title="Delivery map"
      description={tab === 'pins'
        ? 'Every partner branch gets its own pin at its pickup address. Filter to approved sellers to see the network that can actually book today, click a pin for that branch, or a district to zoom the map to it.'
        : 'Every city, by district, with the zone it delivers under. See which cities have a merchant branch and which do not.'}
    >
      {showZones ? (
        <div className="tabs" role="tablist" style={{ margin: '0 0 14px' }}>
          <button type="button" className={tab === 'pins' ? 'on' : ''} onClick={() => setTab('pins')}>Branch pins</button>
          <button type="button" className={tab === 'zones' ? 'on' : ''} onClick={() => setTab('zones')}>Zones &amp; cities</button>
        </div>
      ) : null}
      {tab === 'pins' ? <BranchMap /> : <ZoneMap embedded initialView="sellers" />}
    </Page>
  );
}
