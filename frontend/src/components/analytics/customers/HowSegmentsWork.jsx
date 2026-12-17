export default function HowSegmentsWork() {
  return <details className="customers-how">
    <summary>How segments work</summary>
    <ul>
      <li><strong>Dormant:</strong> no purchase in over 180 days.</li>
      <li><strong>At risk:</strong> used to buy a lot, but not lately.</li>
      <li><strong>Champion:</strong> top scores for buying recently, often and in value.</li>
      <li><strong>Regular:</strong> buys recently and fairly often.</li>
      <li><strong>Occasional:</strong> everyone else.</li>
    </ul>
    <p>
      Each customer is scored 1 to 5 against your other customers for how recently (R), how often (F) and how much (M) they buy.
      Values are before tax and net of credit notes.
    </p>
    <p>
      "Buying less than usual" is different: it compares a customer with their own earlier buying, not with other customers.
    </p>
  </details>
}
