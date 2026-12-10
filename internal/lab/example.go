package lab

import _ "embed"

//go:embed reservation.json
var reservation []byte

func Example() (Scenario, error) {
	return ParseScenario(reservation)
}
