import Bounty.RefreshVesting

/-- Prove successful refreshVesting updates the four liquidity counters as scheduled. -/
def Bounty.Target : Prop := AmmChallenges.RefreshVesting.Goal
