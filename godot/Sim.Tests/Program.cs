using CityDriver.Sim.Tests;

if (args is ["--revforge"]) { RevforgeTests.Run(); return Check.Finish(); }
if (args is ["--ours"]) { ComponentTests.Run(); BehaviourTests.Run(); Traces.Run(); return Check.Finish(); }

ComponentTests.Run();
BehaviourTests.Run();
Traces.Run();
RevforgeTests.Run();
return Check.Finish();
