export default function HowWorkedOut({ formula }) {
  return <details className="reorder-how">
    <summary>How this is worked out</summary>
    {formula && <p className="reorder-formula">{formula}</p>}
    <ul>
      <li>Reorder at is what you expect to sell while a new order arrives, plus a safety cushion.</li>
      <li>Your own low-stock level for a product acts as a minimum: reorder at is never lower than it.</li>
      <li>Days between restocks are estimated from your purchase bills. With fewer than 3 bills, the default is used.</li>
    </ul>
  </details>
}
