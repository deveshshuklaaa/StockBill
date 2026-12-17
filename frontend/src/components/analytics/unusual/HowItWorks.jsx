export default function HowItWorks() {
  return <details className="unusual-how">
    <summary>How this works</summary>
    <ul>
      <li>Each entry is compared with the past year of sales for the same product or the same customer.</li>
      <li>The middle half of those past values is treated as the typical range.</li>
      <li>Sensitivity controls how far outside that range an entry must be before it is shown.</li>
    </ul>
  </details>
}
