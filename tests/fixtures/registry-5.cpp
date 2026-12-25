// clang-format off
/** Step table for truncated_cuboctahedron_truncate33_truncate33_truncate33. */
inline constexpr OpStep
    TRUNCATED_CUBOCTAHEDRON_TRUNCATE33_TRUNCATE33_TRUNCATE33_STEPS[] = {
        {Op::TRUNCATE, 0.33f},
        {Op::TRUNCATE, 0.33f},
        {Op::TRUNCATE, 0.33f},
};
// clang-format on
/**
 * Authored recipe for truncated_cuboctahedron_truncate33_truncate33_truncate33.
 */
inline constexpr Recipe
    TRUNCATED_CUBOCTAHEDRON_TRUNCATE33_TRUNCATE33_TRUNCATE33_RECIPE =
        make_recipe(
            BaseMesh::TRUNCATED_CUBOCTAHEDRON,
            TRUNCATED_CUBOCTAHEDRON_TRUNCATE33_TRUNCATE33_TRUNCATE33_STEPS);

// Append this Entry to islamic_registry.
    {"truncatedCuboctahedron_truncate33_truncate33_truncate33",
     generate_recipe<
         TRUNCATED_CUBOCTAHEDRON_TRUNCATE33_TRUNCATE33_TRUNCATE33_RECIPE>,
     Category::COMPLEX,
     &TRUNCATED_CUBOCTAHEDRON_TRUNCATE33_TRUNCATE33_TRUNCATE33_RECIPE},
