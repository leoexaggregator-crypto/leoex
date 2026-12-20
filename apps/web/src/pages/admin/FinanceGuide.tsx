import { Link } from 'react-router-dom';
import { Page } from '../../components/Shell';
import { TERMS } from '../../components/FinanceHelp';

/**
 * The finance section explained for someone who has never seen it: how the
 * money moves, one parcel worked through with real numbers, which page
 * answers which question, and what every word means.
 */

const PAGES: [string, string, string][] = [
  ['How much profit did LEOEX make?', 'Overview', '/admin/finance'],
  ['Where did the money from one order go?', 'Overview → By order', '/admin/finance'],
  ['Which merchant or courier earns us the most?', 'Overview → By merchant / By courier', '/admin/finance?view=sellers'],
  ['Is profit going up or down?', 'Profit over time', '/admin/profit'],
  ['Which COD cash has not reached us yet?', 'COD', '/admin/cod'],
  ['A merchant wants a statement of their orders', 'Merchant statements', '/admin/seller-statements'],
  ['Who do we owe, and who owes us?', 'Merchant balances', '/admin/seller-money'],
  ['A merchant uploaded a bank slip', 'Top-ups (slips)', '/admin/seller-payments'],
  ['It is payout day', 'Pay merchants', '/admin/payout-run'],
  ['Was merchant X paid, and when?', 'Payout history', '/admin/settlements'],
  ['A merchant needs a manual correction', 'Credit / debit notes', '/admin/adjustments'],
  ['How much do we owe each delivery company?', 'Courier payable', '/admin/carrier-settlements'],
  ['Do all the numbers agree?', 'Reconciliation', '/admin/balance'],
];

export function FinanceGuide() {
  return (
    <Page title="Finance guide"
      description="How money moves through LEOEX, in the words courier companies use. Read this once and every finance page will make sense.">

      <div className="card">
        <h3 style={{ marginTop: 0 }}>1. How the money moves</h3>
        <div className="fg-flow">
          <div className="fg-step"><span className="n">1</span><h4>Merchant books a parcel</h4>
            <p>LEOEX sets the <b>delivery charge</b>. If it is COD, the <b>COD amount</b> is the goods price, plus the delivery charge when the recipient pays.</p></div>
          <div className="fg-step"><span className="n">2</span><h4>Courier delivers</h4>
            <p>The delivery company (e.g. Daraz Express) delivers and the rider collects the <b>COD</b>. We now owe that company its <b>courier cost</b>.</p></div>
          <div className="fg-step"><span className="n">3</span><h4>Courier sends the COD to us</h4>
            <p>This is the <b>COD remittance</b>. Until it arrives, the cash is "COD with courier". We pay the courier its cost.</p></div>
          <div className="fg-step"><span className="n">4</span><h4>We pay the merchant</h4>
            <p>On payout day the merchant gets the <b>net payable</b>: COD − delivery charge − fees + their commission. LEOEX keeps its margin.</p></div>
        </div>
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <h3 style={{ marginTop: 0 }}>2. One parcel, worked through</h3>
        <p className="hint" style={{ marginTop: 0 }}>A merchant sells goods for Rs 2,500. The delivery charge is Rs 385, and the recipient pays everything at the door.</p>
        <div className="fg-two">
          <div>
            <h4 style={{ margin: '4px 0 6px' }}>Where the Rs 385 delivery charge goes</h4>
            <table className="fg-sum"><tbody>
              <tr><td>Courier cost — paid to the delivery company</td><td>Rs 265.00</td></tr>
              <tr><td>Merchant commission — paid to the merchant</td><td>Rs 60.00</td></tr>
              <tr><td>LEOEX margin — ours</td><td>Rs 60.00</td></tr>
              <tr className="tot"><td>Delivery charge</td><td>Rs 385.00</td></tr>
            </tbody></table>
          </div>
          <div>
            <h4 style={{ margin: '4px 0 6px' }}>What the merchant is paid</h4>
            <table className="fg-sum"><tbody>
              <tr><td>COD collected (goods 2,500 + delivery 385)</td><td>Rs 2,885.00</td></tr>
              <tr><td>− Delivery charge</td><td>− Rs 385.00</td></tr>
              <tr><td>+ Merchant commission</td><td>+ Rs 60.00</td></tr>
              <tr className="tot"><td>Net payable to merchant</td><td>Rs 2,560.00</td></tr>
            </tbody></table>
          </div>
        </div>
        <p style={{ marginBottom: 0, fontSize: 13.5, color: 'var(--ink-2)', lineHeight: 1.6 }}>
          <b>Counter paid instead?</b> If the sender paid the Rs 385 in cash at the merchant's shop, the rider collects only Rs 2,500.
          The merchant already holds our Rs 385, so they are paid 2,500 − 385 + 60 = <b>Rs 2,175</b>. With no COD at all the line is
          −385 + 60 = <b>−Rs 325</b>: the merchant owes us that, and it comes off their next payout or they pay it in with a top-up slip.
          <br /><b>Came back?</b> No commission is earned. The merchant pays the outbound courier cost (the return policy) plus the return charge.
          <br /><b>COD handling fee?</b> If there is one, it is taken from the merchant's payout and is LEOEX income.
        </p>
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <h3 style={{ marginTop: 0 }}>3. Which page answers which question</h3>
        <div className="fg-qa">
          {PAGES.map(([q, name, to]) => <div key={q}><span>{q}</span><Link to={to}>{name} →</Link></div>)}
        </div>
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <h3 style={{ marginTop: 0 }}>4. What the words mean</h3>
        <dl className="fg-terms" style={{ margin: 0 }}>
          {TERMS.map((t) => (
            <div key={t.term}>
              <dt>{t.term}</dt>
              <dd>{t.means}{t.aka ? <> <span className="aka">Also called: {t.aka}.</span></> : null}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Page>
  );
}
