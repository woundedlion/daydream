// clang-format off
/** Step table for truncated_tetrahedron_kis_gyro. */
inline constexpr OpStep TRUNCATED_TETRAHEDRON_KIS_GYRO_STEPS[] = {
    {Op::KIS},
    {Op::GYRO},
};
// clang-format on
/** Authored recipe for truncated_tetrahedron_kis_gyro. */
inline constexpr Recipe TRUNCATED_TETRAHEDRON_KIS_GYRO_RECIPE = make_recipe(
    BaseMesh::TRUNCATED_TETRAHEDRON, TRUNCATED_TETRAHEDRON_KIS_GYRO_STEPS);

// Append this Entry to islamic_registry.
    {"truncatedTetrahedron_kis_gyro",
     generate_recipe<TRUNCATED_TETRAHEDRON_KIS_GYRO_RECIPE>, Category::COMPLEX,
     &TRUNCATED_TETRAHEDRON_KIS_GYRO_RECIPE},
