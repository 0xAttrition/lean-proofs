import Bounty.RequireSolvent

/-- Characterize success of requireSolvent on both vaults, including overflow. -/
def Bounty.Target : Prop := AmmChallenges.RequireSolvent.Goal
